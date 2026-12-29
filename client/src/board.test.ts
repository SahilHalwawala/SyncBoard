import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { addCard, applyTextChange, moveCard, readCards } from './board'

const titles = (doc: Y.Doc) => readCards(doc).map((c) => c.title.toString())

function sync (a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
}

function boardWith (...names: string[]) {
  const doc = new Y.Doc()
  const ids = names.map((n) => addCard(doc, 'todo', n, 'Test'))
  return { doc, ids }
}

describe('board operations', () => {
  test('new cards go to the end of the column', () => {
    expect(titles(boardWith('a', 'b', 'c').doc)).toEqual(['a', 'b', 'c'])
  })

  test('a card can be moved before another card', () => {
    const { doc, ids } = boardWith('a', 'b', 'c')
    moveCard(doc, ids[2], 'todo', ids[1])
    expect(titles(doc)).toEqual(['a', 'c', 'b'])
  })

  test('two people moving one card agree on the result without duplicates', () => {
    const { doc: a, ids } = boardWith('a')
    const b = new Y.Doc()
    sync(a, b)
    moveCard(a, ids[0], 'doing')
    moveCard(b, ids[0], 'done')
    sync(a, b)
    expect(readCards(a)).toHaveLength(1)
    expect(readCards(a)[0].column).toBe(readCards(b)[0].column)
  })

  test.each([
    ['fix bug', 'fix the bug'],
    ['hi 😀', 'hi 😁'],
    ['𝐀 done', '𝐁 done'],
    ['😀', '']
  ])('editing %j into %j keeps the text intact', (before, after) => {
    const { doc } = boardWith(before)
    applyTextChange(readCards(doc)[0].title, after)
    expect(titles(doc)).toEqual([after])
  })
})
