export function parseReleaseId(input) {
  const value = String(input ?? '').toLowerCase()
  const match = /^(\d{8})-([0-9a-f]{6})$/.exec(value)
  if (!match) throw new Error('Release id must be YYYYMMDD-abcdef.')
  const [year, month, day] = [Number(value.slice(0, 4)), Number(value.slice(4, 6)), Number(value.slice(6, 8))]
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error('Release date must be a valid UTC calendar date.')
  return { date: match[1], shortSha: match[2], tag: `release-${value}` }
}

export function uniqueCommit(matches, releaseId) {
  if (!Array.isArray(matches) || matches.length !== 1 || !/^[0-9a-f]{40}$/.test(matches[0])) throw new Error(`Six-character prefix must identify exactly one main commit; found ${matches?.length ?? 0}.`)
  const sha = matches[0]
  if (!sha.startsWith(releaseId.shortSha)) throw new Error('Resolved commit does not match release suffix.')
  return sha
}
