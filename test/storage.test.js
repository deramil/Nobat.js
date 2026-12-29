import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRooms } from "@deramil/nobat";
import { ticTacToe } from "../examples/tic-tac-toe/game.js";

const games = { ttt: ticTacToe };
const login = (r, n) => r.login({ guest: n.repeat(64) });
function custom() {
  let revision = 0;
  const records = new Map();
  return {
    load: async () => ({ revision, entries: [...records] }),
    async commit(expected, changes) {
      if (expected !== revision) return false;
      for (const [key, value] of changes) {
        if (value === null) records.delete(key);
        else records.set(key, value);
      }
      revision++;
      return true;
    },
  };
}

async function contract(t, storage) {
  let time = 1234;
  const open = () => createRooms({ storage, games, now: () => time });
  let rooms = await open();
  t.after(() => rooms.close());
  async function restart() {
    if (storage === "memory") return;
    await rooms.close();
    rooms = await open();
  }
  const [a, b, c] = await Promise.all(
    ["a", "b", "c"].map((k) => login(rooms, k)),
  );
  assert.equal(new Set([a, b, c]).size, 3);
  function call(id, action, extra = {}) {
    const game = rooms.state(id, "ttt").game;
    return rooms.command(id, "ttt", {
      game: game?.id,
      version: game?.version,
      action,
      ...extra,
    });
  }
  const { token } = (await call(a, "challenge", { target: b })).outgoing;
  await restart();
  assert.equal(await login(rooms, "a"), a);
  assert.equal((await call(b, "inbox")).incoming[0].token, token);
  assert.equal((await call(c, "acceptInvite", { token })).issue, "invalidLink");
  const lobby = (await call(b, "acceptInvite", { token })).game;
  assert.equal((await call(c, "acceptInvite", { token })).issue, "invalidLink");
  await Promise.all([call(a, "ready"), call(b, "ready")]);
  const x = lobby.w.id;
  const moves = await Promise.all(
    [0, 1].map((args) => call(x, "move", { move: "place", args })),
  );
  assert.deepEqual(
    moves.map((m) => m.rejected),
    [false, true],
  );
  await restart();
  const live = rooms.state(a, "ttt").game;
  assert.equal(live.state[0], "w");
  assert.equal(live.state[1], null);
  time += 300001;
  await rooms.sweep();
  assert.deepEqual(rooms.state(b, "ttt").game.result, {
    winner: "w",
    reason: "timeout",
  });
  await call(a, "rematch");
  const second = (await call(b, "acceptRematch")).game;
  assert.ok(second.id > live.id);
  await call(b, "leaveLobby");
  const expired = (await call(a, "makeLink")).outgoing;
  time += 600001;
  await rooms.sweep();
  await restart();
  assert.equal(
    (await call(c, "acceptInvite", { token: expired.token })).issue,
    "invalidLink",
  );
  assert.equal((await call(a, "join")).key, "queue");
  assert.ok((await call(c, "join")).game.id > second.id);
}

test("memory contract", (t) => contract(t, "memory"));
test("custom adapter contract", (t) => contract(t, custom()));
test("SQLite file contract and owned connection cleanup", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nobat-"));
  await t.test("restart", (sub) =>
    contract(sub, "sqlite://" + join(dir, "test.sqlite")),
  );
  rmSync(dir, { recursive: true });
});
test("SQLite client stays open after service shutdown", async (t) => {
  const client = new DatabaseSync(":memory:");
  t.after(() => client.close());
  await t.test("restart", (sub) => contract(sub, { type: "sqlite", client }));
  assert.equal(
    client.prepare("SELECT COUNT(*) AS n FROM room_players").get().n,
    3,
  );
});

test("publish only after commit, discard failed commands including seat and queue changes", async (t) => {
  const store = custom();
  const r = await createRooms({ storage: store, games });
  t.after(() => r.close());
  const a = await login(r, "a"),
    b = await login(r, "b");
  await r.command(a, "ttt", { action: "join" });
  const changes = [];
  r.subscribe((id) => changes.push(id));
  const pending = Promise.withResolvers(),
    entered = Promise.withResolvers();
  const commit = store.commit;
  store.commit = () => {
    entered.resolve();
    return pending.promise;
  };
  const match = r.command(b, "ttt", { action: "join" });
  await entered.promise;
  assert.equal(r.state(a, "ttt").key, "queue");
  assert.equal(r.state(b, "ttt").key, "lobby");
  assert.deepEqual(changes, []);
  pending.reject(Error("lost connection"));
  await assert.rejects(match, /lost connection/);
  assert.deepEqual(changes, []);
  store.commit = commit;
  const retry = await r.command(b, "ttt", { action: "join" });
  assert.equal(retry.game.id, 1);
  assert.deepEqual(changes.sort(), [a, b]);
});

async function conflict(t, storage) {
  const first = await createRooms({ storage, games });
  t.after(() => first.close());
  const stale = await createRooms({ storage, games });
  t.after(() => stale.close());
  await login(first, "a");
  await assert.rejects(login(stale, "b"), /revision conflict/);
}
test("a stale writer cannot overwrite an accepted commit", (t) =>
  conflict(t, custom()));
test("invalid inputs never silently switch to memory", async () => {
  for (const storage of [
    "ftp://host",
    { url: "mysql://host", type: "postgres" },
    { client: {}, type: "redis", namespace: "bad key" },
  ]) {
    await assert.rejects(createRooms({ storage, games }), TypeError);
  }
  assert.throws(
    () => createRooms({ db: {}, storage: "memory", games }),
    /not both/,
  );
});

for (const type of ["postgres", "mysql", "mariadb", "redis", "mongodb"]) {
  const url = process.env["NOBAT_TEST_" + type.toUpperCase()];
  if (!url) continue;
  test(
    type + " URL, transaction, recovery and pool reuse",
    { timeout: 90000 },
    async (t) => {
      const namespace = randomUUID();
      await t.test("URL", (sub) => contract(sub, url));
      await t.test("revision", (sub) => conflict(sub, { url, namespace }));
      const { client, close } = await externalClient(type, url);
      t.after(close);
      await t.test("borrowed client", (sub) =>
        contract(sub, { type, client, namespace: randomUUID() }),
      );
      const other = await createRooms({
        storage: { type, client, namespace: randomUUID() },
        games,
      });
      await other.close();
    },
  );
}

async function externalClient(type, url) {
  if (type === "mongodb") {
    const client = await (await import("mongodb")).MongoClient.connect(url);
    return { client, close: () => client.close() };
  }
  if (type === "redis") {
    const client = (await import("redis")).createClient({ url });
    await client.connect();
    return { client, close: () => client.close() };
  }
  const client =
    type === "postgres"
      ? new (await import("pg")).default.Pool({ connectionString: url })
      : (await import("mysql2/promise")).default.createPool(
          url.replace("mariadb:", "mysql:"),
        );
  return { client, close: () => client.end() };
}
