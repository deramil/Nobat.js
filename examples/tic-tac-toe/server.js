import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { attachRoomSocket, createRooms } from "@deramil/nobat";
import { ticTacToe } from "./game.js";

const storage =
  process.env.NOBAT_STORAGE ||
  (process.env.NOBAT_DB ? "sqlite://" + process.env.NOBAT_DB : "memory");
const rooms = await createRooms({ storage, games: { ttt: ticTacToe } });
const pages = new Map([
  ["/", ["text/html", "./index.html"]],
  ["/style.css", ["text/css", "./style.css"]],
  ["/app.js", ["text/javascript", "./app.js"]],
  [
    "/client.js",
    ["text/javascript", import.meta.resolve("@deramil/nobat/client")],
  ],
]);
const server = createServer((req, res) => {
  const page = pages.get(req.url.split("?")[0]);
  if (!page) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": page[0] + "; charset=utf-8" });
  res.end(readFileSync(new URL(page[1], import.meta.url)));
});
attachRoomSocket(server, rooms).on("storageError", console.error);
const timer = setInterval(async () => {
  try {
    await rooms.sweep();
  } catch (error) {
    console.error(error);
  }
}, 500);
server.on("close", () => {
  clearInterval(timer);
  rooms.close();
});
server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
  console.log("Nobat demo at http://127.0.0.1:" + server.address().port);
});
