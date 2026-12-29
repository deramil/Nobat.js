// Reads during an asynchronous commit see the last committed version. A command
// writes only to its own overlay, including transient indexes and queue changes.
export function memoryStore(entries = []) {
  let batch;
  function table(name) {
    const rows = new Map();
    function get(key) {
      const edits = batch?.get(rows);
      return edits?.has(key) ? edits.get(key) : rows.get(key);
    }
    function set(key, value) {
      if (!batch) throw new Error("Write outside a command");
      if (!batch.has(rows)) batch.set(rows, new Map());
      batch.get(rows).set(key, value);
    }
    function* iterate() {
      const edits = batch?.get(rows);
      for (const key of rows.keys()) {
        const value = get(key);
        if (value !== undefined) yield [key, value];
      }
      if (edits)
        for (const [key, value] of edits)
          if (!rows.has(key) && value !== undefined) yield [key, value];
    }
    return {
      name,
      rows,
      get,
      set,
      has: (key) => get(key) !== undefined,
      delete: (key) => set(key, undefined),
      [Symbol.iterator]: iterate,
      *values() {
        for (const [, value] of iterate()) yield value;
      },
    };
  }
  const players = table("player"),
    rooms = table("room"),
    invites = table("invite"),
    counters = table("counter");
  const durable = [players, rooms, invites, counters];
  const accounts = table(),
    queue = table();
  for (const [key, json] of entries) {
    const [name, rawId] = key.split(":");
    const target = durable.find((t) => t.name === name);
    const id = Number(rawId);
    if (!target || !Number.isSafeInteger(id))
      throw new Error("Invalid Nobat record key");
    const value = JSON.parse(json);
    target.rows.set(id, value);
    if (target === players) accounts.rows.set(value.account, id);
  }

  function stage(work) {
    const edits = new Map();
    batch = edits;
    try {
      const value = work();
      const changes = [];
      for (const { name, rows } of durable) {
        for (const [id, record] of edits.get(rows) ?? []) {
          changes.push([
            name + ":" + id,
            record === undefined ? null : JSON.stringify(record),
          ]);
        }
      }
      return {
        value,
        changes,
        apply() {
          for (const [rows, patch] of edits)
            for (const [id, record] of patch) {
              if (record === undefined) rows.delete(id);
              else rows.set(id, record);
            }
        },
      };
    } finally {
      batch = undefined;
    }
  }
  function next(counter) {
    const id = (counters.get(counter) ?? 0) + 1;
    counters.set(counter, id);
    return id;
  }
  function discardIfUnused(id) {
    const row = rooms.get(id);
    if (row && row.seats.every((seat) => players.get(seat).game !== id))
      rooms.delete(id);
  }
  function removeWhere(predicate) {
    const removed = [];
    for (const entry of invites.values()) {
      if (!predicate(entry)) continue;
      invites.delete(entry.host);
      removed.push(entry);
    }
    return removed;
  }
  return {
    stage,
    queue,
    transaction: (work) => work(),
    login(account, pool) {
      if (accounts.has(account)) return accounts.get(account);
      const id = next(1);
      accounts.set(account, id);
      players.set(id, { id, account, pool, game: null });
      return id;
    },
    player(id) {
      const p = players.get(id);
      return p && { ...p };
    },
    room: (id) => rooms.get(id).data,
    due: (time) =>
      Array.from(rooms.values()).filter(
        (r) => r.deadline != null && r.deadline <= time,
      ),
    allocate(w, b) {
      const id = next(2);
      for (const seat of [w, b]) {
        const p = players.get(seat);
        players.set(seat, { ...p, game: id });
        if (p.game) discardIfUnused(p.game);
      }
      rooms.set(id, { seats: [w, b] });
      return id;
    },
    release(id, game) {
      const p = players.get(id);
      if (p.game === game) players.set(id, { ...p, game: null });
    },
    save(id, data, deadline) {
      rooms.set(id, { ...rooms.get(id), data, deadline });
      discardIfUnused(id);
    },
    outgoing(id, time) {
      const entry = invites.get(id);
      if (entry && entry.expires > time) {
        const { kind, token, target, expires } = entry;
        return { kind, token, target, expires };
      }
    },
    inbox(id, time) {
      return Array.from(invites.values())
        .filter((i) => i.target === id && i.expires > time)
        .sort((a, b) => b.expires - a.expires)
        .map(({ kind, host, token, expires }) => ({
          kind,
          host,
          token,
          expires,
        }));
    },
    remove: (token) => removeWhere((i) => i.token === token),
    expire: (time) => removeWhere((i) => i.expires <= time),
    invite: (host, target, token, expires, kind) =>
      invites.set(host, { host, target, token, expires, kind }),
    lookup(token, time) {
      for (const i of invites.values())
        if (i.token === token && i.expires > time) return { ...i };
    },
    clear: (a, b) =>
      removeWhere(
        (i) => i.host === a || i.host === b || i.target === a || i.target === b,
      ),
  };
}
