import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatReleaseId,
  formatUtcDate,
  parseReleaseId,
  resolveLatestRelease,
  resolveReleaseFromCommits,
  uniqueCommit
} from './release-tag.mjs'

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
test('formats UTC release dates and release ids from full commit SHAs', () => {
  assert.equal(formatUtcDate(new Date('2026-12-31T23:59:59Z')), '20261231')
  assert.equal(formatUtcDate(new Date('2027-01-01T00:00:00Z')), '20270101')
  assert.equal(formatReleaseId('254FB71491EA536E96455F09AC7FF48C1BABF167', new Date('2026-12-31T14:15:00Z')), '20261231-254fb7')
  assert.throws(() => formatUtcDate(new Date('invalid')))
  assert.throws(() => formatReleaseId('254fb7', new Date('2026-12-31T14:15:00Z')))
})
test('resolves latest main commit release metadata without manual inputs', () => {
  const commits = [
    '254fb71491ea536e96455f09ac7ff48c1babf167',
    '40759a7b3d84364914d9875ae48293027f66147e',
    '0d86deeb956f75a21963701fe253b97c124490df'
  ]
  assert.deepEqual(resolveLatestRelease(commits, new Date('2026-12-31T14:15:00Z')), {
    releaseId: '20261231-254fb7',
    tag: 'release-20261231-254fb7',
    commit: '254fb71491ea536e96455f09ac7ff48c1babf167',
    date: '20261231',
    shortSha: '254fb7'
  })
  assert.throws(() => resolveLatestRelease([], new Date('2026-12-31T14:15:00Z')))
  assert.throws(() => resolveLatestRelease([
    '254fb71491ea536e96455f09ac7ff48c1babf167',
    '254fb79999999999999999999999999999999999'
  ], new Date('2026-12-31T14:15:00Z')))
})
test('resolves pushed release tag suffix against main commits', () => {
  const commits = [
    '254fb71491ea536e96455f09ac7ff48c1babf167',
    '40759a7b3d84364914d9875ae48293027f66147e'
  ]
  assert.deepEqual(resolveReleaseFromCommits(commits, '20261231-40759a'), {
    releaseId: '20261231-40759a',
    tag: 'release-20261231-40759a',
    commit: '40759a7b3d84364914d9875ae48293027f66147e',
    date: '20261231',
    shortSha: '40759a'
  })
  assert.throws(() => resolveReleaseFromCommits(commits, '20261231-deadbe'))
})
