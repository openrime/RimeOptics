import test from 'node:test'
import assert from 'node:assert/strict'
import { parseReleaseId, uniqueCommit } from './release-tag.mjs'

test('parses date plus six lowercase commit characters', () => {
  assert.deepEqual(parseReleaseId('20261231-abcdef'), { date:'20261231', shortSha:'abcdef', tag:'release-20261231-abcdef' })
  assert.equal(parseReleaseId('20261231-ABCDEF').shortSha, 'abcdef')
})
test('rejects malformed ids, invalid dates and impossible calendar days', () => {
  for (const value of ['', 'v0.1.0', '20261301-abcdef', '20260230-abcdef', '2026121-abcdef', '20261231-abcdeg']) assert.throws(() => parseReleaseId(value))
})
test('requires a unique full main commit matching the short prefix', () => {
  const release = parseReleaseId('20261231-abcdef')
  assert.equal(uniqueCommit(['abcdef0123456789abcdef0123456789abcdef01'], release), 'abcdef0123456789abcdef0123456789abcdef01')
  for (const matches of [[], ['abcdef0123456789abcdef0123456789abcdef01','abcdef1123456789abcdef0123456789abcdef01'], ['1234567890abcdef1234567890abcdef12345678']]) assert.throws(() => uniqueCommit(matches, release))
})
