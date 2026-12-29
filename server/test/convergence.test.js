// These tests show the core CRDT guarantee the whole app relies on:
// two replicas that edit independently (e.g. both offline) always end up
// identical after exchanging updates, no matter who syncs first.

import test from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'

function makeCard (doc, id, text, column) {
  const card = new Y.Map()
  const title = new Y.Text()
  title.insert(0, text)
  card.set('title', title)
  card.set('column', column)
  card.set('order', 1)
  doc.getMap('cards').set(id, card)
}

function card (doc, id) {
  return doc.getMap('cards').get(id)
}

function syncBothWays (a, b) {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
  Y.applyUpdate(b, fromA)
  Y.applyUpdate(a, fromB)
}

function startFromSameState () {
  const a = new Y.Doc()
  const b = new Y.Doc()
  makeCard(a, 'c1', 'Fix bug', 'todo')
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  return [a, b]
}

test('concurrent text edits to the same card both survive', () => {
  const [a, b] = startFromSameState()

  card(a, 'c1').get('title').insert(0, 'Urgent: ')     // A edits the start
  card(b, 'c1').get('title').insert(7, ' in login')    // B edits the end

  syncBothWays(a, b)

  assert.equal(card(a, 'c1').get('title').toString(), 'Urgent: Fix bug in login')
  assert.equal(card(b, 'c1').get('title').toString(), 'Urgent: Fix bug in login')
})

test('concurrent moves of the same card resolve to one column on every replica', () => {
  const [a, b] = startFromSameState()

  card(a, 'c1').set('column', 'doing')
  card(b, 'c1').set('column', 'done')

  syncBothWays(a, b)

  const colA = card(a, 'c1').get('column')
  const colB = card(b, 'c1').get('column')
  assert.equal(colA, colB)
  assert.ok(['doing', 'done'].includes(colA))
  // The card exists exactly once: moving is a field change, not delete + insert.
  assert.equal(a.getMap('cards').size, 1)
})

test('sync order does not matter', () => {
  const [a, b] = startFromSameState()
  const c = new Y.Doc()
  Y.applyUpdate(c, Y.encodeStateAsUpdate(a))

  card(a, 'c1').get('title').insert(0, 'A')
  card(b, 'c1').get('title').insert(0, 'B')
  card(c, 'c1').set('column', 'done')

  const updates = [a, b, c].map((d) => Y.encodeStateAsUpdate(d))
  const forward = new Y.Doc()
  const backward = new Y.Doc()
  updates.forEach((u) => Y.applyUpdate(forward, u))
  updates.reverse().forEach((u) => Y.applyUpdate(backward, u))

  assert.deepEqual(forward.getMap('cards').toJSON(), backward.getMap('cards').toJSON())
})

test('edit vs delete: the delete wins and nothing crashes', () => {
  const [a, b] = startFromSameState()

  a.getMap('cards').delete('c1')
  card(b, 'c1').get('title').insert(0, 'Still editing ')

  syncBothWays(a, b)

  assert.equal(a.getMap('cards').has('c1'), false)
  assert.equal(b.getMap('cards').has('c1'), false)
})
