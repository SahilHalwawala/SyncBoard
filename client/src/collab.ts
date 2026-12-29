// Everything about shared state lives here: the Yjs document, how it syncs,
// and the operations the UI is allowed to perform on it.
//
// Data model (one Y.Doc per board):
//
//   cards: Y.Map<cardId, Y.Map {
//     title:     Y.Text   -> character-level merging of concurrent edits
//     column:    string   -> last-writer-wins when two people move a card
//     order:     number   -> fractional index for position inside a column
//     createdBy: string
//     createdAt: number
//   }>
//
// Moving a card only changes `column` and `order`. Because a move is a field
// update rather than "delete from list A, insert into list B", two people
// moving the same card at once can never duplicate or lose it.

import { useEffect, useState } from 'react'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as board from './board'
import type { Card, ColumnId } from './board'

export type { Card, ColumnId }

export const COLUMNS: { id: ColumnId; title: string }[] = [
  { id: 'todo', title: 'To do' },
  { id: 'doing', title: 'In progress' },
  { id: 'done', title: 'Done' }
]

export interface User {
  name: string
  color: string
}

export interface Peer {
  clientId: number
  user: User
  editing: string | null
  isMe: boolean
}

export type Status = 'connected' | 'connecting' | 'disconnected'

// ---------------------------------------------------------------------------
// Setup

// In production the sync server also serves this page, so reuse its address.
const SYNC_URL: string = import.meta.env.VITE_SYNC_URL ?? (import.meta.env.DEV
  ? 'ws://localhost:1234'
  : `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`)

export const room =
  window.location.hash.slice(1).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'demo'

export const doc = new Y.Doc()
const cards = doc.getMap<Y.Map<unknown>>('cards')

// Network sync. BroadcastChannel is disabled so that two tabs in the same
// browser only talk through the server, which makes the offline demo honest.
export const provider = new WebsocketProvider(SYNC_URL, room, doc, { disableBc: true })

// Local persistence: the board loads instantly and keeps working offline.
// Edits made offline are stored here and merged when the connection returns.
export const localStore = new IndexeddbPersistence(`syncboard-${room}`, doc)

// Undo only tracks this user's own changes (local transactions have origin null),
// so Ctrl+Z never reverts someone else's work.
export const undoManager = new Y.UndoManager(cards, { captureTimeout: 400 })

const NAMES = ['Otter', 'Falcon', 'Lynx', 'Heron', 'Bison', 'Orca', 'Moose', 'Raven', 'Fox', 'Puffin']
const COLORS = ['#e4572e', '#2e86ab', '#3bb273', '#9c51b6', '#f18f01', '#c73e1d', '#1b998b', '#d81159']

function loadUser (): User {
  try {
    const saved = localStorage.getItem('syncboard-user')
    if (saved) return JSON.parse(saved) as User
  } catch { /* storage unavailable, fall through */ }
  const user = {
    name: NAMES[Math.floor(Math.random() * NAMES.length)],
    color: COLORS[Math.floor(Math.random() * COLORS.length)]
  }
  try { localStorage.setItem('syncboard-user', JSON.stringify(user)) } catch { /* ignore */ }
  return user
}

export let me = loadUser()
export const MAX_NAME = 24

/** Change the display name, remember it in this browser and tell everyone else. */
export function setUserName (name: string): string {
  const clean = name.trim().slice(0, MAX_NAME)
  if (!clean) return me.name
  me = { ...me, name: clean }
  try { localStorage.setItem('syncboard-user', JSON.stringify(me)) } catch { /* ignore */ }
  provider.awareness.setLocalStateField('user', me)
  return clean
}

provider.awareness.setLocalStateField('user', me)
provider.awareness.setLocalStateField('editing', null)

// ---------------------------------------------------------------------------
// Board operations, bound to this client's document (logic lives in board.ts)

export const readCards = () => board.readCards(doc)
export const addCard = (column: ColumnId, text: string) => board.addCard(doc, column, text, me.name)
export const moveCard = (id: string, column: ColumnId, beforeId?: string) => board.moveCard(doc, id, column, beforeId)
export const deleteCard = (id: string) => board.deleteCard(doc, id)
export const applyTextChange = board.applyTextChange

export function setEditing (cardId: string | null): void {
  provider.awareness.setLocalStateField('editing', cardId)
}

// ---------------------------------------------------------------------------
// React hooks

/** Re-render whenever the shared document changes (locally or remotely). */
export function useCards (): Card[] {
  const [, setVersion] = useState(0)
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1)
    doc.on('update', bump)
    bump() // catch changes made before we subscribed
    return () => doc.off('update', bump)
  }, [])
  return readCards()
}

function readPeers (): Peer[] {
  const peers: Peer[] = []
  provider.awareness.getStates().forEach((state, clientId) => {
    if (!state.user) return
    peers.push({
      clientId,
      user: state.user as User,
      editing: (state.editing as string | null | undefined) ?? null,
      isMe: clientId === doc.clientID
    })
  })
  return peers
}

export function usePeers (): Peer[] {
  const [peers, setPeers] = useState(readPeers)
  useEffect(() => {
    const update = () => setPeers(readPeers())
    provider.awareness.on('change', update)
    update()
    return () => provider.awareness.off('change', update)
  }, [])
  return peers
}

export function useStatus (): Status {
  const [status, setStatus] = useState<Status>(provider.wsconnected ? 'connected' : 'connecting')
  useEffect(() => {
    const update = (event: { status: Status }) => setStatus(event.status)
    provider.on('status', update)
    if (provider.wsconnected) setStatus('connected') // may have connected already
    return () => provider.off('status', update)
  }, [])
  return status
}

export function useUndoState (): { canUndo: boolean; canRedo: boolean } {
  const read = () => ({ canUndo: undoManager.undoStack.length > 0, canRedo: undoManager.redoStack.length > 0 })
  const [state, setState] = useState(read)
  useEffect(() => {
    const update = () => setState(read())
    undoManager.on('stack-item-added', update)
    undoManager.on('stack-item-popped', update)
    undoManager.on('stack-cleared', update)
    return () => {
      undoManager.off('stack-item-added', update)
      undoManager.off('stack-item-popped', update)
      undoManager.off('stack-cleared', update)
    }
  }, [])
  return state
}
