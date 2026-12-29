// Keep the original table layout so existing installations and SQLite extensions
// can share one connection and the same transaction for game results.
export function sqliteStore(db, owned) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS room_players(
      id INTEGER PRIMARY KEY, account TEXT UNIQUE NOT NULL, pool TEXT NOT NULL, game INTEGER
    );
    CREATE TABLE IF NOT EXISTS rooms(
      id INTEGER PRIMARY KEY, deadline INTEGER, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS room_deadline ON rooms(deadline);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS room_invites(
      host INTEGER PRIMARY KEY, target INTEGER, token TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL, kind TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS room_inbox ON room_invites(target);
    CREATE INDEX IF NOT EXISTS room_expiry ON room_invites(expires);
  `);

  return {
    db,
    queue: new Map(),
    close() {
      if (owned) db.close();
    },
    transaction(work) {
      db.exec("BEGIN");
      try {
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    login(account, pool) {
      db.prepare(
        "INSERT OR IGNORE INTO room_players(account,pool) VALUES(?,?)",
      ).run(account, pool);
      return db
        .prepare("SELECT id FROM room_players WHERE account=?")
        .get(account).id;
    },
    player: (id) => db.prepare("SELECT * FROM room_players WHERE id=?").get(id),
    room: (id) => db.prepare("SELECT data FROM rooms WHERE id=?").get(id).data,
    due: (time) =>
      db.prepare("SELECT data FROM rooms WHERE deadline<=?").all(time),
    allocate(w, b) {
      const id = db
        .prepare("INSERT INTO rooms(data) VALUES('{}')")
        .run().lastInsertRowid;
      db.prepare("UPDATE room_players SET game=? WHERE id IN (?,?)").run(
        id,
        w,
        b,
      );
      return id;
    },
    release(id, game) {
      db.prepare("UPDATE room_players SET game=NULL WHERE id=? AND game=?").run(
        id,
        game,
      );
    },
    save(id, data, deadline) {
      db.prepare("UPDATE rooms SET data=?,deadline=? WHERE id=?").run(
        data,
        deadline,
        id,
      );
    },
    outgoing: (id, time) =>
      db
        .prepare(
          "SELECT kind,token,target,expires FROM room_invites WHERE host=? AND expires>?",
        )
        .get(id, time),
    inbox: (id, time) =>
      db
        .prepare(
          "SELECT kind,host,token,expires FROM room_invites WHERE target=? AND expires>? ORDER BY expires DESC",
        )
        .all(id, time),
    remove: (token) =>
      db.prepare("DELETE FROM room_invites WHERE token=?").run(token),
    expire: (time) =>
      db
        .prepare(
          "DELETE FROM room_invites WHERE expires<=? RETURNING host,target",
        )
        .all(time),
    invite(host, target, token, expires, kind) {
      db.prepare(
        "INSERT INTO room_invites(host,target,token,expires,kind) VALUES(?,?,?,?,?)",
      ).run(host, target, token, expires, kind);
    },
    lookup: (token, time) =>
      db
        .prepare("SELECT * FROM room_invites WHERE token=? AND expires>?")
        .get(token, time),
    clear: (a, b) =>
      db
        .prepare(
          "DELETE FROM room_invites WHERE host IN (?,?) OR target IN (?,?) RETURNING host,target",
        )
        .all(a, b, a, b),
  };
}
