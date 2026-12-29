import { useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import {
  COLUMNS, MAX_NAME, room, provider, undoManager, me, setUserName,
  useCards, usePeers, useStatus, useUndoState,
  addCard, moveCard, deleteCard, applyTextChange, setEditing,
  type Card, type ColumnId, type Peer
} from './collab'

export default function App () {
  const cards = useCards()
  const peers = usePeers()
  const status = useStatus()
  const { canUndo, canRedo } = useUndoState()
  const [offline, setOffline] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)

  const [name, setName] = useState(me.name)
  const saveName = () => setName(setUserName(name))

  // Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z, except while typing in a card.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return
      if ((e.target as HTMLElement).closest('textarea, input')) return
      e.preventDefault()
      if (e.shiftKey) undoManager.redo()
      else undoManager.undo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const toggleOffline = () => {
    if (offline) provider.connect()
    else provider.disconnect()
    setOffline(!offline)
  }

  const startEditing = (id: string | null) => {
    setEditingId(id)
    setEditing(id)
  }

  const others = peers.filter((p) => !p.isMe)

  return (
    <div className='app'>
      <header className='topbar'>
        <div className='brand'>
          <span className='logo' aria-hidden>◧</span>
          <span>SyncBoard</span>
          <code className='room'>#{room}</code>
        </div>

        <div className='toolbar'>
          <button onClick={() => undoManager.undo()} disabled={!canUndo} title='Undo (Ctrl+Z)'>↶ Undo</button>
          <button onClick={() => undoManager.redo()} disabled={!canRedo} title='Redo (Ctrl+Shift+Z)'>↷ Redo</button>
          <button onClick={toggleOffline} className={offline ? 'danger' : ''}>
            {offline ? 'Go online' : 'Simulate offline'}
          </button>
          <StatusPill status={offline ? 'disconnected' : status} />
          <form className='name' onSubmit={(e) => { e.preventDefault(); (document.activeElement as HTMLElement).blur() }}>
            <label htmlFor='name'>Your name</label>
            <input
              id='name'
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={saveName}
              maxLength={MAX_NAME}
              style={{ borderColor: me.color }}
            />
          </form>
          <div className='avatars'>
            {others.map((p) => <Avatar key={p.clientId} peer={p} />)}
          </div>
        </div>
      </header>

      <main className='board'>
        {COLUMNS.map((col) => (
          <Column
            key={col.id}
            id={col.id}
            title={col.title}
            cards={cards.filter((c) => c.column === col.id)}
            peers={others}
            editingId={editingId}
            dragId={dragId}
            onEdit={startEditing}
            onDragStart={setDragId}
            onDragEnd={() => setDragId(null)}
          />
        ))}
      </main>

      <footer className='hint'>
        Open this page in a second browser (or an incognito window) to see live sync.
        Try <b>Simulate offline</b> in one of them, edit in both, then reconnect.
      </footer>
    </div>
  )
}

function Column (props: {
  id: ColumnId
  title: string
  cards: Card[]
  peers: Peer[]
  editingId: string | null
  dragId: string | null
  onEdit: (id: string | null) => void
  onDragStart: (id: string) => void
  onDragEnd: () => void
}) {
  const { id, title, cards, peers, editingId, dragId } = props
  const [draft, setDraft] = useState('')
  const [over, setOver] = useState(false)

  const submit = () => {
    const text = draft.trim()
    if (!text) return
    addCard(id, text)
    setDraft('')
  }

  return (
    <section
      className={`column ${over ? 'over' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const cardId = dragId ?? e.dataTransfer.getData('text/plain')
        if (cardId) moveCard(cardId, id)
      }}
    >
      <h2>
        {title} <span className='count'>{cards.length}</span>
      </h2>

      <div className='cards'>
        {cards.map((card) => (
          <CardView
            key={card.id}
            card={card}
            editors={peers.filter((p) => p.editing === card.id)}
            editing={editingId === card.id}
            dragging={dragId === card.id}
            onEdit={props.onEdit}
            onDragStart={props.onDragStart}
            onDragEnd={props.onDragEnd}
            onDropBefore={(draggedId) => moveCard(draggedId, id, card.id)}
          />
        ))}
      </div>

      <form className='add' onSubmit={(e) => { e.preventDefault(); submit() }}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder='Add a card…'
          maxLength={500}
        />
      </form>
    </section>
  )
}

function CardView (props: {
  card: Card
  editors: Peer[]
  editing: boolean
  dragging: boolean
  onEdit: (id: string | null) => void
  onDragStart: (id: string) => void
  onDragEnd: () => void
  onDropBefore: (draggedId: string) => void
}) {
  const { card, editors, editing, dragging } = props
  const ring = editors[0]?.user.color

  return (
    <article
      className={`card ${dragging ? 'dragging' : ''} ${editors.length ? 'remote-editing' : ''}`}
      style={ring ? { boxShadow: `0 0 0 2px ${ring}` } : undefined}
      draggable={!editing}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', card.id)
        e.dataTransfer.effectAllowed = 'move'
        props.onDragStart(card.id)
      }}
      onDragEnd={props.onDragEnd}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        const draggedId = e.dataTransfer.getData('text/plain')
        if (draggedId) props.onDropBefore(draggedId)
      }}
    >
      {editing
        ? <TextEditor ytext={card.title} onDone={() => props.onEdit(null)} />
        : (
          <p className='title' onClick={() => props.onEdit(card.id)} title='Click to edit'>
            {card.title.toString() || <em>Untitled</em>}
          </p>
          )}

      <div className='meta'>
        <span>by {card.createdBy || 'someone'}</span>
        {editors.map((p) => (
          <span key={p.clientId} className='badge' style={{ background: p.user.color }}>
            {p.user.name} is editing
          </span>
        ))}
        <button className='delete' onClick={() => deleteCard(card.id)} aria-label='Delete card'>✕</button>
      </div>
    </article>
  )
}

/**
 * A textarea bound to a Y.Text. Local typing becomes CRDT operations, and
 * remote edits are applied while keeping this user's cursor in place.
 */
function TextEditor ({ ytext, onDone }: { ytext: Y.Text; onDone: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = ref.current!
    el.value = ytext.toString()
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)

    const onRemote = (event: Y.YTextEvent) => {
      if (event.transaction.local) return
      // Shift the cursor by the inserts/deletes that happened before it.
      const shift = (pos: number) => {
        let index = 0
        let result = pos
        for (const op of event.delta) {
          if (op.retain !== undefined) {
            index += op.retain
          } else if (op.insert !== undefined) {
            const len = typeof op.insert === 'string' ? op.insert.length : 1
            if (index < result) result += len
            index += len
          } else if (op.delete !== undefined) {
            if (index < result) result -= Math.min(op.delete, result - index)
          }
        }
        return result
      }
      const start = shift(el.selectionStart)
      const end = shift(el.selectionEnd)
      el.value = ytext.toString()
      el.setSelectionRange(start, end)
    }

    ytext.observe(onRemote)
    return () => ytext.unobserve(onRemote)
  }, [ytext])

  return (
    <textarea
      ref={ref}
      className='editor'
      rows={3}
      onInput={(e) => applyTextChange(ytext, e.currentTarget.value)}
      onBlur={onDone}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault()
          onDone()
        }
      }}
    />
  )
}

function StatusPill ({ status }: { status: string }) {
  const label = status === 'connected' ? 'Live' : status === 'connecting' ? 'Connecting…' : 'Offline (saving locally)'
  return <span className={`status ${status}`}><span className='dot' />{label}</span>
}

function Avatar ({ peer }: { peer: Peer }) {
  return (
    <span className='avatar' style={{ background: peer.user.color }} title={peer.user.name}>
      {peer.user.name}
    </span>
  )
}
