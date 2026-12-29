import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createRooms, defineGame } from "@deramil/nobat";
import { ticTacToe } from "../examples/tic-tac-toe/game.js";

function fixture(t, game = ticTacToe) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let time = 1000;
  const make = () =>
    createRooms({ db, games: { ttt: game, other: game }, now: () => time });
  const rooms = make();
  const [a, b, c] = ["a", "b", "c"].map((key) =>
    rooms.login({ guest: key.repeat(64) }),
  );
  const call = (id, action, extra = {}) => {
    const { game } = rooms.state(id, "ttt");
    return rooms.command(id, "ttt", {
      game: game?.id,
      version: game?.version,
      action,
      ...extra,
    });
  };
  function start() {
    assert.equal(call(a, "join").key, "queue");
    const { game } = call(b, "join");
    call(a, "ready");
    const live = call(b, "ready", { version: game.version }).game;
    assert.equal(live.phase, "playing");
    return [live.w.id, live.b.id];
  }
  const place = (id, args, extra) =>
    call(id, "move", { move: "place", args, ...extra });
  return {
    a,
    b,
    c,
    start,
    call,
    rooms,
    place,
    restart: make,
    advance: (ms) => {
      time += ms;
      rooms.sweep();
    },
  };
}

test("turns, malformed moves, occupied cells and stale versions", (t) => {
  const { start, place, call } = fixture(t);
  const [x, o] = start();
  const before = call(x, "status").game;
  for (const result of [
    place(o, 1),
    place(x, 9),
    place(x, "1"),
    place(x, 0, { move: "constructor" }),
    place(x, 0, { game: 99 }),
  ]) {
    assert.equal(result.rejected, true);
    assert.deepEqual(result.game, before);
  }
  place(x, 0);
  assert.ok(place(o, 0).rejected);
  assert.ok(place(o, 1, { version: before.version }).rejected);
  assert.equal(place(o, 1).game.state[1], "b");
});

test("winning line, finality and rematch with swapped seats", (t) => {
  const { start, place, call } = fixture(t);
  const [x, o] = start();
  for (const [id, cell] of [
    [x, 0],
    [o, 3],
    [x, 1],
    [o, 4],
  ])
    place(id, cell);
  const { game } = place(x, 2);
  assert.deepEqual(game.result, {
    reason: "win",
    winner: "w",
    line: [0, 1, 2],
  });
  assert.ok(place(o, 5).rejected);
  call(x, "rematch");
  const next = call(o, "acceptRematch").game;
  assert.notEqual(next.id, game.id);
  assert.equal(next.phase, "lobby");
  assert.equal(next.w.id, o);
});

test("draw and independent dismissal", (t) => {
  const { start, place, call } = fixture(t);
  const ids = start();
  [0, 1, 2, 4, 3, 5, 7, 6, 8].forEach((cell, i) => place(ids[i % 2], cell));
  assert.equal(call(ids[0], "status").game.result.reason, "draw");
  assert.equal(call(ids[1], "dismiss").key, "lobby");
  assert.ok(call(ids[0], "rematch").rejected);
});

test("private projections hide hands, invalid edits never commit", (t) => {
  const { start, call, restart } = fixture(
    t,
    defineGame({
      setup: () => ({ w: "first", b: "second" }),
      view: (state, side) => ({ mine: state[side] }),
      moves: {
        invalid({ state }) {
          state.w = "changed";
          return false;
        },
      },
    }),
  );
  const [x, o] = start();
  assert.deepEqual(call(x, "move", { move: "invalid" }).game.state, {
    mine: "first",
  });
  assert.deepEqual(restart().state(o, "ttt").game.state, { mine: "second" });
});

test("invitations bind a game and can only be used once", (t) => {
  const { a, b, c, call, rooms } = fixture(t);
  const { token } = call(a, "makeLink").outgoing;
  assert.equal(
    rooms.command(b, "other", { action: "acceptInvite", token }).issue,
    "invalidLink",
  );
  assert.equal(call(b, "acceptInvite", { token }).game.friendly, true);
  assert.equal(call(c, "acceptInvite", { token }).issue, "invalidLink");
});

test("queue leases expire and clocks survive service restarts", (t) => {
  const { a, call, start, advance, restart, place } = fixture(t);
  call(a, "join");
  advance(25000);
  assert.equal(call(a, "status").key, "lobby");
  const [x] = start();
  advance(123);
  const { game } = place(x, 0);
  assert.deepEqual(restart().state(x, "ttt").game, game);
  assert.equal(game.w.ms, 299877);
  advance(300000);
  assert.deepEqual(call(x, "status").game.result, {
    winner: "w",
    reason: "timeout",
  });
});
