// Run: node --test web/scripts/navigation.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { changesDesign, linkedDesign } from '../src/navigation.ts'

test('a share link pasted into an open tab asks for a different design', () => {
  const page = 'https://headroom.test/system-design'
  assert.equal(changesDesign(page, `${page}#d=abc`), true)
  assert.equal(changesDesign(`${page}#d=abc`, `${page}#d=xyz`), true)
  assert.equal(changesDesign(`${page}#d=abc`, page), true) // Back, to the visitor's own draft
  assert.equal(changesDesign('https://headroom.test/', 'https://headroom.test/#d=abc'), true) // older links
  assert.equal(changesDesign(page, `${page}#top`), false)
  assert.equal(changesDesign(`${page}#d=a%2Bb`, `${page}#d=a%2Bb&from=chat`), false)
})

test('the design in a link is read from its hash', () => {
  assert.equal(linkedDesign('#d=a%2Bb'), 'a+b')
  assert.equal(linkedDesign('#top'), null)
  assert.equal(linkedDesign(''), null)
})
