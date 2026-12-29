// Keep untrusted payloads away from room metadata and lifecycle commands.
export function defineGame({ setup, moves, endIf, view = (state) => state }) {
  if (typeof setup !== "function" || !moves || typeof moves !== "object")
    throw new TypeError("Expected setup and moves");
  const handlers = new Map(Object.entries(moves));
  return {
    start: () => ({ turn: "w", state: setup() }),
    project(game, player) {
      if (!Object.hasOwn(game, "state")) return game;
      return { ...game, state: view(game.state, player) };
    },
    act(game, player, { action, move, args }) {
      const apply = handlers.get(move);
      if (action !== "move" || player !== game.turn || !apply) return false;
      const context = { state: game.state, player };
      // Each command starts with a fresh SQLite snapshot. Rejecting discards edits.
      const accepted = apply(context, args);
      if (accepted === false) return false;
      if (accepted !== undefined && accepted !== true)
        throw new TypeError(
          "Moves must be synchronous and return void or boolean",
        );
      const result = endIf?.(context);
      if (result) {
        if (!["w", "b", null].includes(result.winner))
          throw new TypeError("Use winner: w, b or null");
        return { reason: result.winner ? "win" : "draw", ...result };
      }
      game.turn = player === "w" ? "b" : "w";
    },
  };
}
