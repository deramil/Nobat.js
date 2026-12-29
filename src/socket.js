import { WebSocketServer, WebSocket } from "ws";

// A socket authenticates once. Only server-side seat changes can attach it to a room.
export function attachRoomSocket(
  server,
  rooms,
  { path = "/ws", chat = () => false } = {},
) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16384,
    perMessageDeflate: false,
  });
  const accounts = new Map(),
    channels = new Map();
  server.on("upgrade", (req, socket, head) => {
    const origin = req.headers.origin;
    try {
      if (
        req.url !== path ||
        (origin && new URL(origin).host !== req.headers.host)
      )
        return socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
    } catch {
      socket.destroy();
    }
  });
  function send(ws, data) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 512 * 1024) return ws.terminate();
    ws.send(JSON.stringify(data));
  }
  function presence(channel) {
    for (const ws of channel.clients) {
      const peers = [...channel.clients].filter((p) => p.player !== ws.player);
      send(ws, {
        type: "presence",
        room: ws.room,
        connected: !!peers.length,
        voice: peers.some((p) => p.voice),
      });
    }
  }
  function attach(ws, id) {
    ws.seatRoom = id;
    if (id && !chat(ws.kind)) id = null;
    if (ws.room === id) return;
    const old = channels.get(ws.room);
    if (old) {
      old.clients.delete(ws);
      presence(old);
      if (!old.clients.size) channels.delete(ws.room);
    }
    ws.voice = false;
    ws.room = id;
    if (!id) return;
    const channel = channels.get(id) ?? { clients: new Set(), messages: [] };
    channel.clients.add(ws);
    channels.set(id, channel);
    send(ws, { type: "messages", room: id, messages: channel.messages });
    presence(channel);
  }
  const unsubscribe = rooms.subscribe((id, source) => {
    const sockets = accounts.get(id);
    if (!sockets) return;
    const summary = rooms.summary(id);
    for (const ws of sockets) {
      const data =
        ws.origin !== source && ws.kind ? rooms.state(id, ws.kind) : undefined;
      send(ws, { type: "change", summary, data });
      attach(ws, ws.kind === summary.active ? summary.room : null);
    }
  });
  function relay(ws, data, binary) {
    const channel = channels.get(ws.room);
    if (!channel) return;
    if (binary) {
      // 40 ms of mono PCM16 at 16 kHz, prefixed with a room ID.
      if (!ws.voice || data.length !== 1284 || data.readUInt32LE(0) !== ws.room)
        return;
      for (const peer of channel.clients)
        if (
          peer.voice &&
          peer.player !== ws.player &&
          peer.readyState === WebSocket.OPEN &&
          peer.bufferedAmount < 16384
        )
          peer.send(data, { binary: true });
      return;
    }
    if (data.room !== ws.room) return;
    if (data.type === "voice") {
      ws.voice = data.enabled === true;
      presence(channel);
    } else if (data.type === "chat" && typeof data.text === "string") {
      const text = data.text.trim();
      if (!text || text.length > 500) return;
      const message = { from: ws.player, text, at: Date.now() };
      channel.messages.push(message);
      if (channel.messages.length > 50) channel.messages.shift();
      for (const peer of channel.clients)
        send(peer, { type: "chat", room: ws.room, message });
    }
  }
  function background(job) {
    Promise.resolve()
      .then(job)
      .catch((error) => wss.emit("storageError", error));
  }
  wss.on("connection", (ws) => {
    ws.origin = Symbol("socket");
    let pending = Promise.resolve(),
      backlog = 0;
    ws.alive = true;
    const timeout = setTimeout(() => ws.terminate(), 8000);
    ws.on("error", () => ws.terminate());
    ws.on("pong", () => {
      ws.alive = true;
      if (ws.player) background(() => rooms.renew(ws.player, ws.kind));
    });
    ws.on("close", () => {
      clearTimeout(timeout);
      const room = ws.seatRoom;
      attach(ws, null);
      const group = accounts.get(ws.player);
      group?.delete(ws);
      if (!group?.size) accounts.delete(ws.player);
      if (room && ![...(group ?? [])].some((peer) => peer.seatRoom === room))
        background(() => rooms.disconnected(ws.player, room));
    });
    let second = 0,
      frames = 0,
      requests = 0,
      chats = 0;
    async function receive(packet) {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!ws.player) {
        if (packet.type !== "auth" || !(ws.player = await rooms.login(packet)))
          return ws.close(1008);
        if (ws.readyState !== WebSocket.OPEN) return;
        clearTimeout(timeout);
        const group = accounts.get(ws.player) ?? new Set();
        group.add(ws);
        accounts.set(ws.player, group);
        send(ws, {
          type: "ready",
          id: ws.player,
          summary: rooms.summary(ws.player),
        });
        return;
      }
      if (packet.type === "leave") {
        ws.kind = null;
        attach(ws, null);
        return;
      }
      if (packet.type === "call") {
        const { seq, kind, body } = packet;
        if (
          !Number.isSafeInteger(seq) ||
          !rooms.supports(kind) ||
          typeof body?.action !== "string"
        )
          return ws.close(1008);
        ws.kind = kind;
        const data = await rooms.command(ws.player, kind, body, ws.origin);
        if (ws.readyState !== WebSocket.OPEN) return;
        send(ws, { type: "reply", seq, data });
        attach(ws, data.game && !data.game.result ? data.game.id : null);
        return;
      }
      if (packet.type === "chat" && ++chats > 4)
        return send(ws, { type: "slow", room: ws.room });
      relay(ws, packet, false);
    }
    ws.on("message", (bytes, binary) => {
      const tick = Math.floor(Date.now() / 1000);
      if (tick !== second) {
        second = tick;
        frames = requests = chats = 0;
      }
      if (binary) {
        if (++frames > 40 || !ws.player) return ws.close(1008);
        return relay(ws, bytes, true);
      }
      if (++requests > 40 || backlog >= 40) return ws.close(1008);
      let packet;
      try {
        packet = JSON.parse(bytes);
      } catch {
        return ws.close(1008);
      }
      if (!packet || typeof packet !== "object") return ws.close(1008);
      // A slow login or write must not let subsequent frames overtake it.
      backlog++;
      pending = pending
        .then(() => receive(packet))
        .catch((error) => {
          ws.close(1011);
          wss.emit("storageError", error);
        })
        .finally(() => {
          backlog--;
        });
    });
  });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
    }
  }, 10000);
  heartbeat.unref();
  wss.on("close", () => {
    unsubscribe();
    clearInterval(heartbeat);
  });
  server.on("close", () => {
    wss.close();
  });
  return wss;
}
