# SyncBoard

A real-time, **offline-first** collaborative Kanban board. Several people can edit the same board at once, keep working without internet, and every device converges to the same state when it reconnects, with no lost edits.

Built with React + TypeScript, [Yjs](https://github.com/yjs/yjs) CRDTs, and a custom Node.js WebSocket sync server.

<!-- TODO: add a demo GIF here: two browser windows, one goes offline, both edit, reconnect, merge -->

## Features

- **Live collaboration:** cards, edits and moves appear instantly for everyone on the board
- **Offline mode:** edits are stored in IndexedDB and merged automatically on reconnect
- **Character-level text merging:** two people typing in the same card at once both keep their changes
- **Presence:** see who's online and which card each person is editing
- **Per-user undo/redo:** Ctrl+Z only undoes *your* changes, never a teammate's
- **Persistence:** the server saves each board to disk (atomic writes)

## Running it locally

Requires Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev
```

This starts the sync server on `ws://localhost:1234` and the app on http://localhost:5173.

Open the app in two different browsers (or one normal + one incognito window). Each URL hash is a separate board, e.g. `http://localhost:5173/#team-alpha`.

Run the CRDT convergence tests:

```bash
npm test
```

### Try the offline demo

1. Open the board in two browsers side by side.
2. In window A, click **Simulate offline**.
3. Edit the same card's text in both windows, and move a card to different columns in each.
4. Click **Go online** in window A and watch both windows converge.

## How it works

```
 Browser A                         Sync server                      Browser B
┌──────────────┐   CRDT updates   ┌────────────────┐  CRDT updates  ┌──────────────┐
│ React UI     │ ◀──WebSocket───▶ │ Y.Doc per room │ ◀──WebSocket──▶│ React UI     │
│ Y.Doc        │   + presence     │ relays & merges│   + presence   │ Y.Doc        │
│ IndexedDB    │                  │ saves to disk  │                │ IndexedDB    │
└──────────────┘                  └────────────────┘                └──────────────┘
```

Each client holds a full copy of the board as a **Yjs document** (a CRDT). Every change is an operation that can be merged with any other operation in any order and always produces the same result. That's why there's no "last save wins" and no locking.

### Data model

```
cards: Map<cardId, {
  title:     Y.Text   // merged character by character
  column:    string   // last-writer-wins on concurrent moves
  order:     number   // fractional index within the column
  createdBy: string
}>
```

**Key design decision: moving a card is a field update, not a list operation.** A naive design keeps an array of card IDs per column, so a move is "delete from column A, insert into column B." If two people move the same card at the same time, both deletes and both inserts get merged, and the card ends up **duplicated** in two columns. Storing `column` and `order` on the card itself means concurrent moves resolve to a single column on every device. (See `server/test/convergence.test.js`.)

**Ordering** uses fractional indexing: a card dropped between positions 1 and 2 gets order 1.5, so no other card needs renumbering. Ties are broken by card ID so all clients agree on the order.

### Sync server

`server/src/index.js` implements the Yjs sync and awareness protocols directly (about 200 lines) instead of using a prebuilt server:

1. On connect, the server sends its **state vector** (a summary of which operations it has).
2. The client replies with only the operations the server is missing, and vice versa.
3. After that, each new update is merged into the server's copy and relayed to everyone else in the room.
4. The document is saved to disk with a debounce and an atomic rename.

It also validates room names, caps message size, and runs a heartbeat to drop dead connections.

## Project structure

```
client/src/collab.ts      Yjs document, sync providers, board operations, React hooks
client/src/App.tsx        UI: columns, cards, drag-and-drop, live text editor, presence
server/src/index.js       WebSocket sync server with disk persistence
server/test/              CRDT convergence tests
```

## Roadmap

- [ ] Integration test: two real clients through the server, with a simulated network partition
- [ ] Replace float ordering with string-based fractional indexes (floats lose precision after ~50 inserts in the same gap)
- [ ] Postgres persistence + Docker Compose
- [ ] Authentication and per-board access control (signed room tokens)
- [ ] Deploy (server on Fly.io / AWS, client on Vercel / S3 + CloudFront)
- [ ] Load test with k6: concurrent users and sync latency
- [ ] Version history: view and restore snapshots

**Live demo:** https://syncboard-z41y.onrender.com/
(free hosting, so the first load can take about a minute)

Open it in two windows to see live sync. Try **Simulate offline** in one, edit in both, then reconnect.
