import { randomBytes } from "node:crypto";

const lifetime = 10 * 60 * 1000;

export function createInvites(store, player, queue, notify, now) {
  const outgoing = (id) => store.outgoing(id, now());
  const inbox = (id) => store.inbox(id, now());
  const { remove, clear } = store;
  const busy = (p) => p.game || queue.has(p.id) || outgoing(p.id);
  function sweep() {
    for (const entry of store.expire(now())) {
      notify(entry.host);
      if (entry.target) notify(entry.target);
    }
  }
  function create(p, target, kind) {
    if (busy(p)) return "unavailable";
    if (target !== null) {
      const other = Number.isSafeInteger(target) && player(target);
      if (!other || other.id === p.id || p.pool !== other.pool)
        return "notFound";
      if (busy(other) || inbox(target).length >= 12) return "unavailable";
    }
    const token = randomBytes(24).toString("hex");
    store.invite(p.id, target, token, now() + lifetime, kind);
    if (target) notify(target);
    notify(p.id);
  }
  function lookup(p, token, kind) {
    if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) return;
    const entry = store.lookup(token, now());
    if (
      !entry ||
      entry.kind !== kind ||
      entry.host === p.id ||
      (entry.target !== null && entry.target !== p.id)
    )
      return;
    const host = player(entry.host);
    if (!host || host.pool !== p.pool || host.game || queue.has(host.id))
      return;
    return { entry, host };
  }
  function respond(p, body, match, kind) {
    const { action, token } = body;
    if (action === "cancelInvite") {
      const current = outgoing(p.id);
      if (
        typeof token !== "string" ||
        current?.token !== token ||
        current.kind !== kind
      )
        return "invalidLink";
      remove(token);
      if (current.target) notify(current.target);
      notify(p.id);
      return;
    }
    const found = lookup(p, token, kind);
    if (!found) return "invalidLink";
    const { entry, host } = found;
    if (action === "declineInvite") {
      if (entry.target !== p.id) return "invalidLink";
      remove(token);
      notify(host.id);
      notify(p.id);
      return;
    }
    if (busy(p)) return "unavailable";
    match(p, host, now(), true, kind);
  }
  return { create, respond, lookup, outgoing, inbox, sweep, clear };
}
