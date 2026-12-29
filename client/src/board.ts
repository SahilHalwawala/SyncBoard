// Pure board operations on a Y.Doc. No network, storage or React here,
// so they can be unit tested.
import * as Y from 'yjs'

export type ColumnId = 'todo' | 'doing' | 'done'

export interface Card {
  id: string
  title: Y.Text
  column: ColumnId
  order: number
  createdBy: string
}

const cardMap = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('cards')

export function readCards (doc: Y.Doc): Card[] {
  const out: Card[] = []
  cardMap(doc).forEach((m, id) => {
    const title = m.get('title')
    if (!(title instanceof Y.Text)) return
    out.push({
      id,
      title,
      column: (m.get('column') as ColumnId) ?? 'todo',
      order: (m.get('order') as number) ?? 0,
      createdBy: (m.get('createdBy') as string) ?? ''
    })
  })
  // Ties (two people inserting at the same spot) are broken by id so that
  // every client shows the same order.
  return out.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function newId (): string {
  // randomUUID only exists in secure contexts (https or localhost).
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
}

// Fractional indexing: a new position halfway between its neighbours,
// so inserting never requires renumbering other cards.
export function orderBetween (before?: number, after?: number): number {
  if (before === undefined && after === undefined) return 1
  if (before === undefined) return after! - 1
  if (after === undefined) return before + 1
  return (before + after) / 2
}

export function addCard (doc: Y.Doc, column: ColumnId, text: string, createdBy: string): string {
  const id = newId()
  const inColumn = readCards(doc).filter((c) => c.column === column)
  const last = inColumn[inColumn.length - 1]
  doc.transact(() => {
    const card = new Y.Map<unknown>()
    const title = new Y.Text()
    title.insert(0, text)
    card.set('title', title)
    card.set('column', column)
    card.set('order', orderBetween(last?.order, undefined))
    card.set('createdBy', createdBy)
    card.set('createdAt', Date.now())
    cardMap(doc).set(id, card)
  })
  return id
}

/** Move a card into `column`, placed before `beforeId` (or at the end). */
export function moveCard (doc: Y.Doc, id: string, column: ColumnId, beforeId?: string): void {
  const card = cardMap(doc).get(id)
  if (!card || id === beforeId) return
  const others = readCards(doc).filter((c) => c.column === column && c.id !== id)
  let index = beforeId ? others.findIndex((c) => c.id === beforeId) : others.length
  if (index < 0) index = others.length
  const order = orderBetween(others[index - 1]?.order, others[index]?.order)
  doc.transact(() => {
    card.set('column', column)
    card.set('order', order)
  })
}

export function deleteCard (doc: Y.Doc, id: string): void {
  cardMap(doc).delete(id)
}

/** Apply a textarea's new value to a Y.Text as a minimal delete + insert. */
export function applyTextChange (ytext: Y.Text, next: string): void {
  const prev = ytext.toString()
  let start = 0
  while (start < prev.length && start < next.length && prev[start] === next[start]) start++
  let endPrev = prev.length
  let endNext = next.length
  while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
    endPrev--
    endNext--
  }
  // Emoji and some other characters take two UTF-16 units (a surrogate pair).
  // Never cut between the two, or Yjs replaces the halves with U+FFFD.
  const high = (s: string, i: number) => s.charCodeAt(i) >= 0xd800 && s.charCodeAt(i) <= 0xdbff
  const low = (s: string, i: number) => s.charCodeAt(i) >= 0xdc00 && s.charCodeAt(i) <= 0xdfff
  if (start > 0 && high(prev, start - 1)) start--
  if (low(prev, endPrev)) {
    endPrev++
    endNext++
  }
  ytext.doc!.transact(() => {
    if (endPrev > start) ytext.delete(start, endPrev - start)
    if (endNext > start) ytext.insert(start, next.slice(start, endNext))
  })
}
