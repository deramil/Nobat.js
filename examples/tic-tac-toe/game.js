import { defineGame } from "@deramil/nobat";

const lines = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export const ticTacToe = defineGame({
  setup: () => Array(9).fill(null),
  moves: {
    place({ state, player }, cell) {
      if (!Number.isInteger(cell) || state[cell] !== null) return false;
      state[cell] = player;
    },
  },
  endIf({ state, player }) {
    const line = lines.find((row) => row.every((i) => state[i] === player));
    if (line) return { winner: player, line };
    if (state.every(Boolean)) return { winner: null };
  },
});
