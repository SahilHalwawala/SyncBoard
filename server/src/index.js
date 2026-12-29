// SyncBoard sync server
//
// A small WebSocket relay that speaks the Yjs sync + awareness protocols.
// Every "room" (board) has one authoritative Y.Doc in memory. Clients send
// CRDT updates; the server merges them into its copy, forwards them to the
// other clients in the room, and saves the document to disk.
//
// Because Yjs updates are CRDT operations, the server never has to resolve
// conflicts itself: merging is commutative and idempotent, so every replica
// converges to the same state regardless of message order.

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'

const PORT = Number(process.env.PORT ?? 1234)
const HOST = process.env.HOST ?? '0.0.0.0'
const DATA_DIR = process.env.DATA_DIR ?? path.resolve('data')
const SAVE_DEBOUNCE_MS = 2000
const PING_INTERVAL_MS = 30000
// The built React app (npm run build). In development Vite serves it instead.
const STATIC_DIR = fileURLToPath(new URL('../../client/dist', import.meta.url))
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml'
}

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1

const ROOM_NAME = /^[a-zA-Z0-9_-]{1,64}$/

fs.mkdirSync(DATA_DIR, { recursive: true })

/** @type {Map<string, Room>} */
const rooms = new Map()

class Room {
  constructor (name) {
    this.name = name
    this.file = path.join(DATA_DIR, `${name}.ydoc`)
    this.doc = new Y.Doc()
    /** @type {Map<import('ws').WebSocket, Set<number>>} ws -> awareness client IDs it controls */
    this.conns = new Map()
    this.saveTimer = null

    if (fs.existsSync(this.file)) {
      Y.applyUpdate(this.doc, fs.readFileSync(this.file))
    }

    this.awareness = new awarenessProtocol.Awareness(this.doc)
    this.awareness.setLocalState(null) // the server itself has no presence

    // Forward every document change to all clients and schedule a save.
    this.doc.on('update', (update) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      syncProtocol.writeUpdate(encoder, update)
      this.broadcast(encoding.toUint8Array(encoder))
      this.scheduleSave()
    })

    // Forward presence (cursors, who is editing what) to all clients.
    this.awareness.on('update', ({ added, updated, removed }, origin) => {
      const changed = added.concat(updated, removed)
      const owned = this.conns.get(origin)
      if (owned) {
        added.forEach((id) => owned.add(id))
        removed.forEach((id) => owned.delete(id))
      }
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
      encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed))
      this.broadcast(encoding.toUint8Array(encoder))
    })
  }

  broadcast (message) {
    for (const ws of this.conns.keys()) send(ws, message)
  }

  scheduleSave () {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.save(), SAVE_DEBOUNCE_MS)
  }

  save () {
    clearTimeout(this.saveTimer)
    this.saveTimer = null
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, Y.encodeStateAsUpdate(this.doc))
    fs.renameSync(tmp, this.file) // atomic replace, so a crash never leaves a half-written file
  }
}

function getRoom (name) {
  let room = rooms.get(name)
  if (!room) {
    room = new Room(name)
    rooms.set(name, room)
  }
  return room
}

function send (ws, message) {
  if (ws.readyState !== ws.OPEN) return
  ws.send(message, (err) => { if (err) ws.close() })
}

function onConnection (ws, req) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  // Valid room names never need URL decoding, and decoding bad input would throw.
  const name = url.pathname.slice(1)
  if (!ROOM_NAME.test(name)) {
    ws.close(1008, 'invalid room name')
    return
  }

  const room = getRoom(name)
  room.conns.set(ws, new Set())
  ws.binaryType = 'arraybuffer'

  ws.on('message', (data) => {
    try {
      const decoder = decoding.createDecoder(new Uint8Array(data))
      const type = decoding.readVarUint(decoder)
      if (type === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_SYNC)
        syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws)
        // Only reply when the sync step produced a response (e.g. step 2).
        if (encoding.length(encoder) > 1) send(ws, encoding.toUint8Array(encoder))
      } else if (type === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), ws)
      }
    } catch (err) {
      console.error(`[${name}] bad message, closing connection:`, err.message)
      ws.close(1003, 'bad message')
    }
  })

  // Heartbeat so dead connections (closed laptops, dropped Wi-Fi) are cleaned up.
  let alive = true
  ws.on('pong', () => { alive = true })
  const ping = setInterval(() => {
    if (!alive) return ws.terminate()
    alive = false
    ws.ping()
  }, PING_INTERVAL_MS)

  ws.on('close', () => {
    clearInterval(ping)
    const owned = room.conns.get(ws)
    room.conns.delete(ws)
    if (owned?.size) awarenessProtocol.removeAwarenessStates(room.awareness, [...owned], null)
    if (room.conns.size === 0) {
      room.save()
      room.doc.destroy()
      rooms.delete(name)
      console.log(`[${name}] last client left, saved and unloaded`)
    }
  })

  // Sync step 1: send our state vector so the client replies with what we are missing.
  {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_SYNC)
    syncProtocol.writeSyncStep1(encoder, room.doc)
    send(ws, encoding.toUint8Array(encoder))
  }

  // Tell the new client who else is here.
  const states = room.awareness.getStates()
  if (states.size > 0) {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]))
    send(ws, encoding.toUint8Array(encoder))
  }

  console.log(`[${name}] client connected (${room.conns.size} online)`)
}

function serveStatic (req, res) {
  // URL parsing resolves "..", and encoded characters are never decoded,
  // so a request cannot reach files outside STATIC_DIR.
  const { pathname } = new URL(`http://localhost${req.url}`)
  const file = path.join(STATIC_DIR, pathname === '/' ? 'index.html' : pathname)
  fs.readFile(file, (err, body) => {
    if (err) {
      res.writeHead(404)
      return res.end()
    }
    res.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream' })
    res.end(body)
  })
}

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }))
    return
  }
  serveStatic(req, res)
})

const wss = new WebSocketServer({ server, maxPayload: 5 * 1024 * 1024 })
wss.on('connection', onConnection)

server.listen(PORT, HOST, () => {
  console.log(`SyncBoard sync server on ws://${HOST}:${PORT} (data in ${DATA_DIR})`)
})

function shutdown () {
  for (const room of rooms.values()) room.save()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
