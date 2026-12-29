# Contributing

Use Node.js 24 and run `npm ci` followed by `npm test`. For transport changes, run `npm start` and test a match in two fresh tabs, including a reload during play.

Include a regression test for any change to turns, seat visibility or persistence. Update [the protocol](PROTOCOL.md) if a client packet changes. Keep game-specific rules in examples or downstream adapters.

Use test identities and temporary databases. Keep credentials and player data out of issues, commits and screenshots.
