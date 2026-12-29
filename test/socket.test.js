import { once } from "node:events";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { createRooms, attachRoomSocket } from "@deramil/nobat";
import { connect, guestKey } from "@deramil/nobat/client";
import { ticTacToe } from "../examples/tic-tac-toe/game.js";

for (const mode of ["sqlite", "async"])
  test(
    mode + " two live clients, lobby disconnect, authenticated resume and push",
    { timeout: 8000 },
    async (t) => {
      const db = new DatabaseSync(":memory:");
      const server = createServer();
      const storage =
        mode === "sqlite"
          ? { type: "sqlite", client: db }
          : {
              load: async () => ({ revision: 0, entries: [] }),
              commit: async () => {
                await new Promise((resolve) => setTimeout(resolve, 5));
                return true;
              },
            };
      const rooms = await createRooms({ storage, games: { ttt: ticTacToe } });
      const wss = attachRoomSocket(server, rooms);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const url = "ws://127.0.0.1:" + server.address().port + "/ws";
      const clients = [];
      t.after(async () => {
        const closed = once(wss, "close");
        for (const c of clients) c.close();
        for (const peer of wss.clients) peer.terminate();
        server.close();
        await closed;
        await rooms.close();
        db.close();
      });
      const guest = guestKey();
      function open(key, onChange) {
        const c = connect({ url, login: { guest: key }, onChange });
        clients.push(c);
        return c;
      }
      const a = open(guest);
      const push = Promise.withResolvers(),
        reset = Promise.withResolvers();
      const b = open(guestKey(), (data) => {
        if (data.game?.phase === "playing") push.resolve(data.game);
        if (data.game?.version === 3) reset.resolve(data.game);
      });
      const call = (c, action, game) =>
        c.request("ttt", { action, game: game?.id, version: game?.version });
      const { id } = await call(a, "join");
      const { game } = await call(b, "join");
      await call(a, "ready", game);
      a.close();
      const lobby = await reset.promise;
      assert.deepEqual(lobby.ready, { w: false, b: false });
      const resumed = open(guest);
      assert.equal((await call(resumed, "status")).id, id);
      await call(b, "ready", lobby);
      const live = await call(resumed, "ready", lobby);
      assert.deepEqual(await push.promise, live.game);
      assert.equal(live.game.phase, "playing");
    },
  );
