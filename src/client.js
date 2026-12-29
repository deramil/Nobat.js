export function guestKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}

export function connect({
  url = new URL("/ws", location.href),
  login = { guest: guestKey() },
  onSummary,
  onReady,
  onChange,
  onDisconnect,
  onEvent,
  onAudio,
}) {
  const endpoint = new URL(url);
  if (endpoint.protocol === "https:") endpoint.protocol = "wss:";
  if (endpoint.protocol === "http:") endpoint.protocol = "ws:";
  let stopped = false;
  let socket,
    seq = 0,
    ready = false,
    retry,
    delay = 800;
  const pending = new Map();
  function send(data) {
    if (ready && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(data));
      return true;
    }
    return false;
  }
  function reconnect() {
    if (stopped || (socket && socket.readyState !== 3)) return;
    clearTimeout(retry);
    const ws = (socket = new WebSocket(endpoint));
    ws.binaryType = "arraybuffer";
    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", ...login }));
    ws.onmessage = (e) => {
      if (ws !== socket) return;
      if (e.data instanceof ArrayBuffer) return onAudio?.(e.data);
      const event = JSON.parse(e.data);
      if (event.summary) onSummary?.(event.summary);
      if (event.type === "ready") {
        ready = true;
        delay = 800;
        const queued = [...pending.values()];
        for (const call of queued) send(call.packet);
        onReady?.(event, queued.length);
      } else if (event.type === "reply") {
        pending.get(event.seq)?.finish(event.data);
      } else if (event.type === "change") {
        if (event.data) onChange?.(event.data);
      } else onEvent?.(event);
    };
    ws.onclose = (event) => {
      if (ws !== socket) return;
      ready = false;
      for (const call of pending.values()) call.finish();
      if (stopped) return;
      onDisconnect?.(event);
      retry = setTimeout(reconnect, delay);
      delay = Math.min(8000, delay * 2);
    };
  }
  function request(kind, body, signal) {
    return new Promise((resolve, reject) => {
      const packet = { type: "call", kind, seq: ++seq, body };
      const abort = () => finish();
      function finish(data) {
        pending.delete(packet.seq);
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
        if (data) resolve(data);
        else reject(Error("Disconnected"));
      }
      const timeout = setTimeout(() => {
        finish();
        socket.close();
      }, 12000);
      if (stopped || signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      pending.set(packet.seq, { packet, finish });
      if (ready && !send(packet)) abort();
    });
  }

  function cancelPending() {
    for (const call of pending.values()) call.finish();
  }
  reconnect();
  return {
    request,
    send,
    reconnect,
    cancelPending,
    audio(buffer) {
      if (ready && socket.readyState === 1 && socket.bufferedAmount < 16384)
        socket.send(buffer);
    },
    disconnect() {
      socket.close();
    },
    close() {
      stopped = true;
      ready = false;
      clearTimeout(retry);
      cancelPending();
      socket.close();
    },
  };
}
