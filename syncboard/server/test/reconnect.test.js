import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'

async function until (check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await sleep(25)
  }
  assert.fail('timed out waiting for sync')
}

test('offline edits from two clients merge after reconnecting', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncboard-'))
  const entry = fileURLToPath(new URL('../src/index.js', import.meta.url))
  const port = 19000 + Math.floor(Math.random() * 1000)
  const server = spawn(process.execPath, [entry], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  await once(server.stdout, 'data')

  const connect = () => {
    const doc = new Y.Doc()
    const provider = new WebsocketProvider(`ws://127.0.0.1:${port}`, 'room', doc, {
      WebSocketPolyfill: WebSocket,
      disableBc: true
    })
    return { doc, provider, text: doc.getText('title') }
  }
  const a = connect()
  const b = connect()
  t.after(async () => {
    for (const client of [a, b]) {
      client.provider.destroy()
      client.doc.destroy() // also stops the presence timer, so the test can exit
    }
    const exited = once(server, 'exit')
    server.kill()
    await exited // the server saves on shutdown, so wait before removing its folder
    fs.rmSync(dataDir, { recursive: true, force: true })
  })

  await until(() => a.provider.synced && b.provider.synced)
  a.text.insert(0, 'Fix bug')
  await until(() => b.text.toString() === 'Fix bug')

  a.provider.disconnect()
  b.provider.disconnect()
  a.text.insert(0, 'Urgent: ')
  b.text.insert(b.text.length, ' today')
  a.provider.connect()
  b.provider.connect()

  const merged = 'Urgent: Fix bug today'
  await until(() => a.text.toString() === merged && b.text.toString() === merged)
})
