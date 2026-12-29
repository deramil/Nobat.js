# Changes

## 0.2.0

- Choose memory, SQLite, PostgreSQL, MySQL, MariaDB, MongoDB, Redis or a custom adapter through one storage option.
- Reuse open clients or install a single optional driver for a network URL. Existing synchronous SQLite integrations continue to work.
- Serialize network writes, reject stale revisions and send room updates after commit. Add asynchronous socket handling and service shutdown.
- Run the storage contract against disposable databases in CI. See [Storage](STORAGE.md) for deployment limits.

## 0.1.0

- Extracted the room service, clock, invitations, WebSocket server and browser connection from Pocket Arcade.
- Added a two-seat game API with server-side validation and per-player state views.
- Added a playable tic-tac-toe example, English and Persian guides and Node.js tests.
