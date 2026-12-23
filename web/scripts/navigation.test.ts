// Run: node --test web/scripts/navigation.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { challengeLink, changesDesign, linkedChallenge, linkedDesign, shareHash } from '../src/navigation.ts'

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

test('a link can carry a challenge and the visitor\'s work on it', () => {
  const page = 'https://headroom.test/system-design'
  assert.equal(shareHash('a+b'), '#d=a%2Bb')
  const both = shareHash('a+b', 'c+d')
  assert.deepEqual([linkedDesign(both), linkedChallenge(both)], ['a+b', 'c+d'])
  assert.equal(challengeLink('c+d'), '/system-design#c=c%2Bd')
  assert.equal(changesDesign(`${page}#c=one`, `${page}#c=two`), true)
  assert.equal(changesDesign(`${page}#c=one&d=x`, `${page}#c=one`), true) // the link again, to start over
  assert.equal(changesDesign(`${page}#c=one&d=x`, `${page}#d=x&c=one`), false)
})
