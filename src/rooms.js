import { randomInt, createHash } from "node:crypto";
import { createInvites } from "./invites.js";
import { deadline, prepare, lobbyAction, startHand, spend } from "./clock.js";

const lease = 25000;
function defaults(kind, seconds = 300, target = 1) {
  if (
    Number.isSafeInteger(seconds) &&
    seconds >= 60 &&
    seconds <= 86400 &&
    target === 1
  )
    return { seconds, target, increment: 0 };
}

export function createEngine(
  store,
  notify,
  {
    games: adapters,
    extensions = {},
    now = Date.now,
    authenticate,
    settingsFor = defaults,
    decode = JSON.parse,
    linkBase = () => null,
  },
) {
  const games = new Map(
    adapters instanceof Map ? adapters : Object.entries(adapters),
  );
  if (!games.size) throw new TypeError("Register at least one game");
  const { db, player, queue } = store;
  const invites = createInvites(store, player, queue, notify, now);
  const room = (id) => decode(store.room(id));
  const context = {
    db,
    player,
    room,
    notify,
    now,
    queue,
    invites,
  };
  const multiplayer = new Map();
  for (const [kind, setup] of Object.entries(extensions)) {
    if (games.has(kind)) throw new Error("Duplicate game: " + kind);
    multiplayer.set(kind, setup(context));
  }
  function login({ auth, guest }) {
    let pool, account;
    if (auth) {
      const identity = authenticate?.(auth);
      if (
        !identity ||
        typeof identity.pool !== "string" ||
        typeof identity.account !== "string"
      )
        return;
      ({ pool, account } = identity);
    } else if (typeof guest === "string" && /^[a-f0-9]{64}$/.test(guest)) {
      pool = "guest";
      account = createHash("sha256").update(guest).digest("hex");
    } else return;
    return store.login(account, pool);
  }
  function save(g, result) {
    const affected = new Set([g.w.id, g.b.id]);
    store.transaction(() => {
      if (!g.id) {
        for (const { host, target } of invites.clear(g.w.id, g.b.id)) {
          affected.add(host);
          if (target) affected.add(target);
        }
        g.id = store.allocate(g.w.id, g.b.id);
      }
      if (result) {
        g.phase = "finished";
        g.result = result;
        g.endedAt = now();
        games.get(g.kind).finish?.(g);
      }
      g.version++;
      store.save(g.id, JSON.stringify(g), deadline(g));
    });
    queue.delete(g.w.id);
    queue.delete(g.b.id);
    for (const id of affected) notify(id);
  }
  function match(a, b, time, friendly, kind, previousSettings) {
    const adapter = games.get(kind);
    const seat = (p) => ({ id: p.id, ...adapter.seat?.(p) });
    const [w, black] = previousSettings || randomInt(2) ? [a, b] : [b, a];
    const game = {
      kind,
      friendly,
      w: seat(w),
      b: seat(black),
      createdAt: time,
      version: 0,
      ...adapter.initial?.(),
    };
    prepare(game, previousSettings ?? settingsFor(kind));
    save(game);
  }
  function join(p, kind, time) {
    let rival,
      best = Infinity;
    for (const q of queue.values()) {
      if (q.seen + lease <= time) {
        queue.delete(q.id);
        notify(q.id);
        continue;
      }
      if (q.id === p.id || q.pool !== p.pool || q.kind !== kind) continue;
      const distance = games.get(kind).distance?.(p, q) ?? 0;
      if (distance < best) {
        best = distance;
        rival = q;
      }
    }
    if (rival) return match(p, rival, time, false, kind);
    queue.set(p.id, { ...p, kind, seen: time });
    notify(p.id);
  }
  function expire(g, time) {
    if (multiplayer.has(g.kind)) return multiplayer.get(g.kind).expire(g);
    if (deadline(g) === null || time < deadline(g)) return false;
    if (g.phase === "interval") {
      startHand(g, games.get(g.kind), g.nextAt);
      if (time < deadline(g)) {
        save(g);
        return true;
      }
    }
    g[g.turn].ms = 0;
    g.at = time;
    save(g, {
      reason: "timeout",
      winner: g.turn === "w" ? "b" : "w",
    });
    return true;
  }
  function sweep() {
    invites.sweep();
    const time = now();
    for (const [id, q] of queue)
      if (q.seen + lease <= time) {
        queue.delete(id);
        notify(id);
      }
    for (const row of store.due(time)) expire(decode(row.data), time);
  }
  function renew(id, kind) {
    if (multiplayer.has(kind)) return multiplayer.get(kind).renew(id);
    const q = queue.get(id);
    if (q && q.kind === kind && q.seen + lease > now())
      queue.set(id, { ...q, seen: now() });
  }
  function disconnected(id, roomId) {
    if (!roomId || player(id)?.game !== roomId) return;
    const g = room(roomId);
    if (g.phase !== "lobby" || multiplayer.has(g.kind)) return;
    const side = g.w.id === id ? "w" : "b";
    if (!g.ready[side]) return;
    g.ready[side] = false;
    save(g);
  }
  // Lobby cancellation releases both seats. After a result each player can
  // leave independently, even if the other has already joined a new game.
  function leave(g, side) {
    const leaving = side ? [g[side].id] : [g.w.id, g.b.id];
    if (side) {
      delete g.rematch;
      g.left = true;
    } else g.phase = "cancelled";
    g.version++;
    store.transaction(() => {
      for (const id of leaving) store.release(id, g.id);
      store.save(g.id, JSON.stringify(g), deadline(g));
    });
    for (const id of [g.w.id, g.b.id]) {
      if (leaving.includes(id) || player(id).game === g.id) notify(id);
    }
    return true;
  }
  function afterGame(g, side, body, time) {
    const other = side === "w" ? "b" : "w";
    const rival = player(g[other].id);
    if (body.action === "dismiss") return leave(g, side);
    if (g.left || rival.game !== g.id || body.version !== g.version)
      return false;
    if (body.action === "rematch" && !g.rematch) {
      g.rematch = side;
      delete g.declined;
    } else if (body.action === "cancelRematch" && g.rematch === side)
      delete g.rematch;
    else if (body.action === "declineRematch" && g.rematch === other) {
      delete g.rematch;
      g.declined = side;
    } else if (body.action === "acceptRematch" && g.rematch === other) {
      match(
        player(g.b.id),
        player(g.w.id),
        time,
        g.friendly,
        g.kind,
        settingsFor(g.kind, g.settings.seconds, g.settings.target),
      );
      return true;
    } else return false;
    save(g);
    return true;
  }
  function play(g, id, body, time) {
    if (g.id !== body.game) return false;
    const side = g.w.id === id ? "w" : "b";
    const adapter = games.get(g.kind);
    if (g.result) return afterGame(g, side, body, time);
    if (g.phase === "lobby") {
      if (body.action === "leaveLobby") return leave(g);
      if (!lobbyAction(g, side, body, time, adapter, settingsFor)) return false;
      save(g);
      return true;
    }
    if (g.version !== body.version || g.phase !== "playing") return false;
    // expire() has already rejected a move at or past the deadline.
    const turn = g.turn;
    spend(g, turn, time);
    const result =
      body.action === "resign"
        ? { reason: "resign", winner: side === "w" ? "b" : "w" }
        : adapter.act(g, side, body);
    if (result === false) return false;
    g[turn].ms += adapter.bonus?.(g, body, result) ?? 0;
    if (result && adapter.continueMatch?.(g, result, time)) save(g);
    else save(g, result);
    return true;
  }
  function summary(id) {
    const p = player(id);
    const g = p.game ? room(p.game) : null;
    return {
      active: g?.kind || queue.get(id)?.kind || invites.outgoing(id)?.kind,
      room: g && !g.result ? g.id : null,
      invitations: [
        ...new Set(invites.inbox(id).map((i) => i.kind)),
        ...Array.from(multiplayer)
          .filter(([, service]) => service.inbox?.(id).length)
          .map(([name]) => name),
      ],
    };
  }
  function state(id, kind, body = {}) {
    const p = player(id);
    if (multiplayer.has(kind))
      return multiplayer.get(kind).state(p, p.game ? room(p.game) : null);
    const { pool } = p;
    const base = { id, now: now(), kind, ...games.get(kind).stats?.(p) };
    const game = p.game ? room(p.game) : null;
    const q = queue.get(id);
    const outgoing = invites.outgoing(id);
    if (game?.kind === kind) {
      const side = game.w.id === id ? "w" : "b";
      const { project } = games.get(kind);
      return {
        ...base,
        key: game.id + "-" + game.version,
        side,
        game: project ? project(game, side) : game,
      };
    }
    if (q?.kind === kind) return { ...base, key: "queue" };
    if (outgoing?.kind === kind)
      return {
        ...base,
        key: "invite",
        outgoing,
        linkBase: linkBase(kind, pool),
      };
    return {
      ...base,
      key: "lobby",
      other: game?.kind || q?.kind || outgoing?.kind,
      incoming: invites.inbox(id).filter((i) => i.kind === kind),
      ...games.get(kind).lobby?.(p, body),
    };
  }
  function command(id, kind, body) {
    if (multiplayer.has(kind)) {
      const p = player(id);
      return multiplayer
        .get(kind)
        .command(p, p.game ? room(p.game) : null, body);
    }
    const adapter = games.get(kind);
    if (!adapter) throw Error("Unknown game");
    const { action, target } = body;
    const p = player(id);
    const time = now();
    let issue,
      preview,
      visitor,
      rejected = false;
    const g = p.game ? room(p.game) : null;
    const other = g?.kind || queue.get(id)?.kind || invites.outgoing(id)?.kind;
    if (action === "inbox")
      return {
        incoming: invites.inbox(id).filter((i) => i.kind === kind),
        changed: !!other,
      };
    const extra = adapter.extra?.(id, body);
    if (extra !== undefined) return extra;
    if (
      other &&
      other !== kind &&
      !["status", "visit"].includes(action) &&
      !adapter.queries?.includes(action)
    )
      issue = "unavailable";
    else if (g && g.kind === kind) {
      if (!expire(g, time) && !["status", "cancel", "join"].includes(action))
        rejected = !play(g, id, body, time);
    } else if (action === "challenge" || action === "makeLink") {
      invites.sweep();
      issue =
        action === "challenge" && !Number.isSafeInteger(target)
          ? "notFound"
          : invites.create(p, action === "challenge" ? target : null, kind);
    } else if (
      ["acceptInvite", "declineInvite", "cancelInvite"].includes(action)
    ) {
      issue = invites.respond(p, body, match, kind);
    } else if (action === "openLink") {
      const found = invites.lookup(p, body.token, kind);
      if (found && found.entry.target === null) preview = found.entry;
      else issue = "invalidLink";
    } else if (action === "visit") {
      const rival = Number.isSafeInteger(target) && player(target);
      if (!rival || rival.id === p.id || rival.pool !== p.pool)
        issue = "notFound";
      else visitor = adapter.visit?.(rival) ?? { id: rival.id };
    } else if (action === "join") {
      if (invites.outgoing(id)) issue = "unavailable";
      else join(p, kind, time);
    } else if (action === "cancel") {
      queue.delete(id);
      notify(id);
    } else if (action === "status") renew(id, kind);
    else if (!adapter.queries?.includes(action)) rejected = true;
    return { ...state(id, kind, body), rejected, issue, visitor, preview };
  }

  return {
    login,
    command,
    summary,
    state,
    renew,
    disconnected,
    sweep,
    supports: (kind) => multiplayer.has(kind) || games.has(kind),
  };
}
