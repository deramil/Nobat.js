import { connect, guestKey } from "./client.js";

const get = (id) => document.getElementById(id);
const symbol = { w: "X", b: "O" };
let current,
  pending = false,
  online = false,
  skew = 0;
const client = connect({
  login: { guest: (sessionStorage.nobatGuest ||= guestKey()) },
  onReady() {
    online = true;
    get("connection").textContent = "Connected";
    get("connection").className = "live";
    send("status");
  },
  onDisconnect() {
    online = false;
    get("connection").textContent = "Reconnecting";
    get("connection").className = "";
    render();
  },
  onChange: update,
});

function update(snapshot) {
  current = snapshot;
  skew = snapshot.now - Date.now();
  render();
}

async function send(action, extra = {}) {
  if (pending || !online) return;
  const game = current?.game;
  pending = true;
  render();
  try {
    update(
      await client.request("ttt", {
        action,
        game: game?.id,
        version: game?.version,
        ...extra,
      }),
    );
  } catch {
    get("status").textContent = "Connection lost. Trying again…";
  } finally {
    pending = false;
    render();
  }
}

function button(label, action) {
  const item = document.createElement("button");
  item.textContent = label;
  item.disabled = pending || !online || !action;
  if (action) item.onclick = action;
  return item;
}

function tick() {
  const game = current?.game;
  if (!game) return;
  for (const seat of document.querySelectorAll("#seats span")) {
    const who = seat.dataset.seat;
    const running = game.phase === "playing" && game.turn === who;
    seat.classList.toggle("active", running);
    const elapsed = running ? Math.max(0, Date.now() + skew - game.at) : 0;
    const seconds = Math.max(0, Math.ceil((game[who].ms - elapsed) / 1000));
    seat.querySelector("time").textContent =
      Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }
}
setInterval(tick, 250);

function render() {
  const { game, side, key } = current ?? {};
  const actions = get("buttons");
  actions.replaceChildren();
  const offer = (label, action) =>
    actions.append(button(label, () => send(action)));
  let status = "Play a live match with another player.";
  let hint = "Open this page in a second tab to play both sides.";
  const playing = game?.phase === "playing";
  const mine = playing && game.turn === side;
  get("seats").hidden = !game;
  if (game) {
    for (const seat of document.querySelectorAll("#seats span"))
      seat.querySelector("b").textContent =
        seat.dataset.seat === side ? "You" : "Rival";
    tick();
    hint = "";
    if (game.phase === "lobby") {
      const ready = game.ready[side];
      status = ready
        ? "Waiting for your rival to get ready…"
        : "Match found. You’re " + symbol[side] + ".";
      offer(ready ? "Unready" : "Ready", ready ? "unready" : "ready");
      offer("Leave", "leaveLobby");
    } else if (playing) {
      status = mine ? "Your turn" : "Rival’s turn";
      offer("Resign", "resign");
      actions.firstChild.className = "resign";
    } else {
      const { winner, reason } = game.result;
      status = !winner
        ? "Draw"
        : winner === side
          ? "You won!"
          : "Your rival won";
      if (reason === "timeout") status += " · Time’s up";
      if (reason === "resign") status += " · Resignation";
      if (!game.left) {
        if (!game.rematch) offer("Rematch", "rematch");
        else if (game.rematch === side) {
          hint = "Waiting for your rival…";
          offer("Cancel request", "cancelRematch");
        } else offer("Accept rematch", "acceptRematch");
      }
      offer("Leave", "dismiss");
    }
  } else if (key === "queue") {
    status = "Looking for a rival…";
    offer("Cancel", "cancel");
  } else offer("Find a match", "join");
  get("status").textContent = online ? status : "Waiting for a connection…";
  get("hint").textContent = hint;
  const board = get("board");
  board.classList.toggle("preview", !game);
  const position = game
    ? (game.state ?? Array(9).fill(null))
    : ["w", null, "b", null, "w", null, "b", "w", "b"];
  const focused = document.activeElement?.dataset.cell;
  board.replaceChildren(
    ...position.map((value, i) => {
      const item = button(
        symbol[value] ?? "",
        mine && !value && (() => send("move", { move: "place", args: i })),
      );
      item.dataset.cell = i;
      if (value) item.dataset.seat = value;
      if (game?.result?.line?.includes(i)) item.className = "win";
      item.setAttribute(
        "aria-label",
        "Cell " + (i + 1) + ", " + (symbol[value] ?? "empty"),
      );
      return item;
    }),
  );
  if (focused) board.children[focused].focus({ preventScroll: true });
}
render();
