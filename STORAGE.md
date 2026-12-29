# Storage in Nobat.js 0.2

Use `await createRooms({ storage, games })` with any supported backend. All adapters ship in `@deramil/nobat`. The library imports only the driver selected by a connection URL. With an existing client, Nobat uses that object directly.

## Pick a backend

| Storage option | Prerequisite | Lifetime |
| --- | --- | --- |
| `"memory"` | None | Isolated maps per service, cleared on restart |
| `"sqlite://games.db"` | Node's built-in SQLite | Local file relative to the process working directory |
| `"postgres://localhost:5432/games"` or `postgresql://` | `npm install pg@8` | PostgreSQL table `nobat_records` |
| `"mysql://localhost/games"` or `mariadb://` | `npm install mysql2@3` | InnoDB table `nobat_records` |
| `"mongodb://localhost/games?replicaSet=rs0"` or `mongodb+srv://` | `npm install mongodb@8`, transactions enabled | Collection `nobat_<namespace>` |
| `"redis://localhost:6379/0"` or `rediss://` | `npm install redis@6`, permission to run Lua scripts | Hash `nobat:<namespace>` |

For absolute SQLite paths use `sqlite:///var/lib/nobat/games.db` or `sqlite://D:/games/db.sqlite`. Nobat passes everything after `sqlite://` as a filename. Create the parent directory first.

Supply connection URLs through environment variables. Create the target SQL database before connecting. The application needs permission to create the table and read and write records. For MongoDB use a replica set or a transaction-capable sharded cluster. A single standalone MongoDB server cannot run this adapter. Configure Redis persistence and a non-evicting policy when games need to survive restarts. A lost Redis connection requires reopening a URL-created service.

```js
import { createRooms } from "@deramil/nobat";

const rooms = await createRooms({
  games,
  storage: { url: process.env.DATABASE_URL, namespace: "arcade" },
});
```

For network databases the default namespace is `default`. Use 1–64 lowercase letters, digits, underscores or hyphens. One namespace belongs to one running service. Different namespaces can use the same database.

## Reuse a client

```js
const rooms = await createRooms({
  games,
  storage: { type: "postgres", client: pool, namespace: "arcade" },
});
```

| Type | Client |
| --- | --- |
| `sqlite` | Open Node `DatabaseSync` |
| `postgres` | `pg.Pool` |
| `mysql` or `mariadb` | Promise pool from `mysql2/promise` |
| `mongodb` | Connected `MongoClient`. Optionally supply `database` alongside `client` |
| `redis` | Connected node-redis client |

Call `await rooms.close()` after stopping incoming traffic and timers. It drains pending writes and closes URL-created connections. Close borrowed clients yourself. You can listen for socket-side errors with `attachRoomSocket(server, rooms).on("storageError", handleError)`.

## Upgrade and concurrency

The 0.1 form `createRooms({ db, games })` remains synchronous and uses the existing SQLite schema. It is equivalent to passing `storage: { type: "sqlite", client: db }`. Pass only one of `storage` and `db`. SQLite extensions with direct queries still need a SQLite client. Selecting another backend starts a separate data set. Nobat does not copy data between backends.

Use `await` on service creation, `login`, `command`, `sweep`, `renew`, `disconnected` and `close` to make your code portable. `state` and `summary` read the last committed version synchronously. Game rules, authentication and projection hooks remain synchronous. Keep side effects out of rule callbacks.

Network and custom adapters load player records, current rooms, invitations and ID counters into RAM at startup. Size the process for this working set. Writes are serialized per service. A command commits only its changed records in one atomic batch. Changes to turn state, seats, counters, invitations and notifications become visible together after persistence succeeds. Once both seats leave, the network and memory adapters discard the room. Keep a separate archive if you need history. SQLite preserves completed rooms for existing integrations.

Queues, presence and chat history are transient. Running several writers on one namespace is unsupported. Revision checks reject stale writes. If a revision conflicts or the outcome of a network write is unknown, stop accepting commands and reopen the service from durable storage.

## Custom persistence

Supply an object directly as `storage`. Implement these methods using your database's transactions or an equivalent conditional write.

- `await load()` returns a consistent `{ revision, entries }`. Start with `{ revision: 0, entries: [] }`. Entries are pairs of an opaque string key and a JSON string.
- `await commit(expected, changes)` checks the current revision, applies every pair and increments the revision by one atomically. A null value deletes the key. Return `true` on success or `false` on revision mismatch. Throw on storage errors. Keep the same representation when reloading.
- `await close()` is optional and releases adapter resources.

The [storage tests](test/storage.test.js) include a minimal adapter, restart checks, simultaneous commands and a rejected commit. The [CI workflow](.github/workflows/test.yml) runs the same contract against disposable databases. Only set `NOBAT_TEST_*` URLs for dedicated throwaway databases.
