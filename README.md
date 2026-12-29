# Nobat.js

[![Tests](https://github.com/deramil/nobat.js/actions/workflows/test.yml/badge.svg)](https://github.com/deramil/nobat.js/actions/workflows/test.yml) · [فارسی](README.fa.md) · [Game example](examples/tic-tac-toe/game.js) · [Storage](STORAGE.md) · [Protocol](PROTOCOL.md) · [npm](https://www.npmjs.com/package/@deramil/nobat)

**Run a two-player game on your own Node.js server.** Write the rules as JavaScript functions. Nobat pairs players, checks whose turn it is and sends each player a fresh view of the board over WebSockets. The name comes from نوبت, the Persian word for “turn”.

<img align="right" width="246" src="https://raw.githubusercontent.com/deramil/Nobat.js/v0.2.0/examples/tic-tac-toe/match.png" alt="A live tic-tac-toe match with two clocks and four moves played">

## Play the example

Use Node.js 24 and npm.

```sh
git clone https://github.com/deramil/nobat.js.git
cd nobat.js
npm ci
npm start
```

Open [localhost](http://127.0.0.1:3000) in two fresh tabs. Click **Find a match** and **Ready** in each. Play a move, reload the tab and continue. Each tab keeps its guest key in session storage. Duplicating a tab can copy its key.

The demo binds to loopback. Set `PORT` to change the port and `NOBAT_DB` to a SQLite file to keep matches across server restarts. The demo defaults to memory. Set `NOBAT_STORAGE` to a storage URL to override `NOBAT_DB`.

<br clear="right">

## Use it in your game

Start with memory or SQLite. For a network database, install the driver for the backend you use.

```sh
npm install @deramil/nobat
```

| Storage | Example `storage` value | Optional driver |
| --- | --- | --- |
| Memory | `"memory"` | Built in |
| SQLite | `"sqlite://games.sqlite"` | Built in |
| PostgreSQL | `"postgres://localhost/games"` | `pg` |
| MySQL / MariaDB | `"mysql://localhost/games"` | `mysql2` |
| MongoDB replica set | `"mongodb://localhost/games?replicaSet=rs0"` | `mongodb` |
| Redis | `"redis://localhost:6379/0"` | `redis` |

See [storage and migration](STORAGE.md) to reuse an existing pool, add a custom adapter or upgrade a 0.1 installation.

In this example players take one or two stones. Whoever takes the last stone wins. Save the code as `server.mjs` and run `node server.mjs`.

```js
import { createServer } from "node:http";
import { createRooms, defineGame, attachRoomSocket } from "@deramil/nobat";

const stones = defineGame({
  setup: () => ({ left: 12 }),
  moves: {
    take({ state }, count) {
      if (![1, 2].includes(count) || count > state.left) return false;
      state.left -= count;
    },
  },
  endIf({ state, player }) {
    if (!state.left) return { winner: player };
  },
});

const rooms = await createRooms({
  storage: process.env.NOBAT_STORAGE || "sqlite://games.sqlite",
  games: { stones },
});
const server = createServer((req, res) => res.writeHead(404).end());
attachRoomSocket(server, rooms).on("storageError", console.error);
setInterval(async () => {
  try { await rooms.sweep(); } catch (error) { console.error(error); }
}, 500).unref();
server.listen(3000, "127.0.0.1");
```

Run this client in two terminals with Node.js 24. It joins, readies up and takes one stone each turn. The same client module works in browsers. See the [interactive client](examples/tic-tac-toe/app.js) and [static file setup](examples/tic-tac-toe/server.js).

```js
import { connect } from "@deramil/nobat/client";

const client = connect({
  url: "ws://127.0.0.1:3000/ws",
  onReady: () => send({ action: "join" }),
  onChange: play,
});

async function send(body) {
  play(await client.request("stones", body));
}

function play({ game, side }) {
  if (!game) return;
  const ref = { game: game.id, version: game.version };
  if (game.phase === "lobby" && !game.ready[side])
    return send({ ...ref, action: "ready" });
  if (game.result) {
    console.log("Winner", game.result.winner);
    client.close();
  } else if (game.turn === side) {
    return send({ ...ref, action: "move", move: "take", args: 1 });
  }
}
```

## Rules and state

- `setup()` returns JSON-compatible state. The first player is `w`, the second is `b`. Nobat randomizes the seats.
- A move receives `{ state, player }` and a client-supplied argument. Validate the argument and mutate state synchronously. Return `false` to discard changes. Accepted moves switch turns. Nobat checks the seat, game ID, version and clock.
- `endIf({ state, player })` runs after accepted moves. Return `{ winner: "w" }`, `{ winner: "b" }` or `{ winner: null }` for a draw. Omit a result to continue.
- Both players see the full state by default. For hidden hands, supply `view(state, player)` and return only public data and that player's hand. Results are public.
- `rooms.sweep()` handles timeouts and expired invitations and queue entries. Keep it running even when clients disconnect.

## Scope of 0.2

Run one Node.js process per storage namespace. Network adapters load players, current rooms and invitations into memory on startup and persist incremental changes before notifying clients. Queues, connections and optional chat history live in memory. Reconnection fetches the latest snapshot. Use `onReady` to request `status` after reconnecting. Unacknowledged moves are never automatically replayed.

The public game helper supports alternating two-player games. [Pocket Arcade](https://github.com/deramil/pocket-arcade) uses lower-level adapters for chess and backgammon, plus its own multiplayer rules for Hokm and Ludo. Those integration hooks are experimental.

For public deployments use HTTPS with WebSocket upgrades at `/ws`, keep guest credentials private and plan storage retention. The demo has no account recovery. SQLite retains completed games.

## Development

Run `npm test` for rule, storage and WebSocket tests. Run `npm pack --dry-run` to inspect the package. See [Contributing](CONTRIBUTING.md) and [Changes](CHANGELOG.md).

Extracted and adapted from [Pocket Arcade](https://github.com/deramil/pocket-arcade/tree/7ebf32159e3e0ff30f37202c5191c041b44db9d5). Licensed under [GPL-3.0-only](LICENSE). The [ws](https://github.com/websockets/ws) dependency uses the MIT license.
