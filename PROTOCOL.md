# Room protocol

Use `connect` from `@deramil/nobat/client` in a browser or Node.js. The server owns the HTTP upgrade path, which defaults to `/ws`. Browsers use the same host as the page. A different path must be configured on both ends.

## Session

```js
const client = connect({
  login: { guest: sessionStorage.playerKey ||= guestKey() },
  onReady: () => refresh(),
  onChange: render,
  onDisconnect: showOffline,
});
async function refresh() {
  render(await client.request("ttt", { action: "status" }));
}
```

Import `guestKey` from the client module. Treat the key as a password. Each new key creates a new player. For an external identity pass `login: { auth: token }` and provide a synchronous `authenticate(token)` to `createRooms`. Verify the credential on the server and return a stable `{ account, pool }` with a provider-prefixed account string or return undefined. Guest access remains enabled in its own pool.

The socket sends `auth` and waits for `ready`. Each request wraps the command in `{ type: "call", kind, seq, body }`. A `reply` echoes the sequence number. Other subscribed clients receive `change` events. A connection follows the last requested game kind. Use `client.close()` for a permanent disconnect. Pending requests reject on disconnect or after 12 seconds. Refresh on reconnect before submitting another move.

## Commands

Pass the action and fields below in the second argument to `client.request(kind, body)`. For room commands include numeric `game` and `version` from the latest snapshot's `game.id` and `game.version`.

| Action | Fields | Effect |
| --- | --- | --- |
| status | | Read a snapshot |
| join / cancel | | Enter or leave the matchmaking queue |
| makeLink | | Create a ten-minute invitation and read outgoing.token |
| challenge | target | Invite a specific player ID in your pool |
| acceptInvite / declineInvite / cancelInvite | token | Accept, decline a targeted invite or cancel your own |
| settings | game, version, seconds, target | Propose 60–86400 seconds per player and target 1 |
| ready / unready / leaveLobby | game, version | Confirm settings, withdraw consent or cancel the room |
| move | game, version, move, args | Run a named move with JSON arguments |
| resign | game, version | End play |
| rematch / acceptRematch / declineRematch / cancelRematch | game, version | Negotiate a new game with reversed seats |
| dismiss | game, version | Leave a finished game |

A snapshot has `id`, `kind`, server time `now` in milliseconds and `key`. In a room it also contains `side` and `game`. The built-in phases are `lobby`, `playing` and `finished`. Check `rejected` and `issue` before assuming success. Render the returned snapshot even on a stale move.

Queue entries expire after 25 seconds without renewal. Heartbeats renew active clients. Closing the last connected socket in a lobby clears that player's readiness. During play the clock keeps running. The server accepts simultaneous ready commands for the same settings.

## Optional room channels

Chat and voice are off by default. Enable them per game with `attachRoomSocket(server, rooms, { chat: kind => kind === "ttt" })`. Send `{ type: "chat", room: game.id, text }` with `client.send`. Handle `messages`, `chat`, `presence` and `slow` through `onEvent`. Up to 50 messages remain while the channel has members.

Voice relay requires both peers to send `{ type: "voice", room: game.id, enabled: true }`. Each binary frame contains a 4-byte little-endian room ID and 40 ms of 16 kHz mono PCM16 audio. The host app supplies capture, consent and playback. The client exposes `audio(buffer)` and `onAudio`.
