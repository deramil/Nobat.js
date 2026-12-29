import { createEngine } from "../rooms.js";
import { memoryStore } from "./memory.js";
import { sqliteStore } from "./sqlite.js";
import { openBackend } from "./network.js";

export function createRooms(options) {
  const { db, storage } = options;
  if (db && storage !== undefined)
    throw new TypeError("Pass db or storage, not both");
  if (db) return service(options, sqliteStore(db, false));
  if (storage === "memory" || storage?.type === "memory")
    return service(options, memoryStore());
  if (storage?.type === "sqlite" && storage.client)
    return service(options, sqliteStore(storage.client, false));
  if (typeof storage === "string" && storage.startsWith("sqlite://")) {
    const path = storage.slice("sqlite://".length);
    if (!path) throw new TypeError("Missing SQLite filename");
    return openFile(options, path);
  }
  if (!storage) throw new TypeError("Specify storage or an existing SQLite db");
  return openRemote(options);
}

async function openFile(options, path) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path);
  try {
    return service(options, sqliteStore(db, true));
  } catch (error) {
    db.close();
    throw error;
  }
}

async function openRemote(options) {
  const backend = await openBackend(options.storage);
  try {
    const { revision, entries } = await backend.load();
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      !Array.isArray(entries)
    )
      throw new TypeError("Invalid storage snapshot");
    return service(options, memoryStore(entries), backend, revision);
  } catch (error) {
    await backend.close?.();
    throw error;
  }
}

function service(options, store, backend, revision = 0) {
  const listeners = new Set();
  let changed;
  const engine = createEngine(store, (id) => changed.add(id), options);
  let tail = Promise.resolve(),
    closed = false,
    closing;
  function dispatch(method, args, source) {
    if (closed) throw new Error("Nobat service is closed");
    function run() {
      const ids = new Set();
      changed = ids;
      const work = () => engine[method](...args);
      let staged;
      try {
        staged = store.stage ? store.stage(work) : { value: work() };
      } finally {
        changed = undefined;
      }
      function publish() {
        staged.apply?.();
        for (const id of ids)
          for (const listener of listeners) listener(id, source);
        return staged.value;
      }
      if (!backend || !staged.changes.length) return publish();
      return Promise.resolve(backend.commit(revision, staged.changes)).then(
        (ok) => {
          if (ok !== true)
            throw new Error(
              "Nobat storage revision conflict. Reopen the service.",
            );
          revision++;
          return publish();
        },
      );
    }
    // Serialize writes per service. A rejected write discards the overlay and
    // must not break later commands or deliver notifications.
    if (!backend) return run();
    const result = tail.then(run);
    tail = result.catch(() => {});
    return result;
  }
  return {
    ...engine,
    login: (login) => dispatch("login", [login]),
    command: (id, kind, body, source) =>
      dispatch("command", [id, kind, body], source),
    renew: (id, kind) => dispatch("renew", [id, kind]),
    disconnected: (id, room) => dispatch("disconnected", [id, room]),
    sweep: () => dispatch("sweep", []),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      if (!closed) {
        closed = true;
        if (backend) closing = tail.then(() => backend.close?.());
        else store.close?.();
      }
      return closing;
    },
  };
}
