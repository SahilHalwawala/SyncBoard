import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

test('a malformed room name is rejected without crashing the server', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncboard-'))
  const entry = fileURLToPath(new URL('../src/index.js', import.meta.url))
  const port = 18000 + Math.floor(Math.random() * 1000)
  const server = spawn(process.execPath, [entry], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  t.after(() => {
    server.kill()
    fs.rmSync(dataDir, { recursive: true, force: true })
  })
  await once(server.stdout, 'data') // the server logs once it is listening

  const ws = new WebSocket(`ws://127.0.0.1:${port}/%`)
  const [code] = await once(ws, 'close')
  assert.equal(code, 1008)

  const res = await fetch(`http://127.0.0.1:${port}/health`)
  assert.equal(res.status, 200)
})
