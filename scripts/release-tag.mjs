export function formatUtcDate(now = new Date()) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error('Release timestamp must be a valid Date.')
  const year = String(now.getUTCFullYear()).padStart(4, '0')
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  const day = String(now.getUTCDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

export function parseReleaseId(input) {
  const value = String(input ?? '').toLowerCase()
  const match = /^(\d{8})-([0-9a-f]{6})$/.exec(value)
  if (!match) throw new Error('Release id must be YYYYMMDD-abcdef.')
  const [year, month, day] = [Number(value.slice(0, 4)), Number(value.slice(4, 6)), Number(value.slice(6, 8))]
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error('Release date must be a valid UTC calendar date.')
  return { date: match[1], shortSha: match[2], tag: `release-${value}` }
}

export function formatReleaseId(commitSha, now = new Date()) {
  const sha = String(commitSha ?? '').trim().toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Commit SHA must be a 40-character hexadecimal string.')
  const releaseId = `${formatUtcDate(now)}-${sha.slice(0, 6)}`
  parseReleaseId(releaseId)
  return releaseId
}

export function uniqueCommit(matches, releaseId) {
  if (!Array.isArray(matches) || matches.length !== 1 || !/^[0-9a-f]{40}$/.test(matches[0])) throw new Error(`Six-character prefix must identify exactly one main commit; found ${matches?.length ?? 0}.`)
  const sha = matches[0]
  if (!sha.startsWith(releaseId.shortSha)) throw new Error('Resolved commit does not match release suffix.')
  return sha
}

export function resolveReleaseFromCommits(mainCommits, releaseId) {
  if (!Array.isArray(mainCommits)) throw new Error('Main commit list must be an array.')
  const normalized = mainCommits.map(sha => String(sha ?? '').trim().toLowerCase()).filter(Boolean)
  if (normalized.length === 0) throw new Error('Main commit list must not be empty.')
  for (const sha of normalized) {
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Main commit list contains an invalid commit SHA.')
  }
  const parsed = parseReleaseId(releaseId)
  const matches = normalized.filter(sha => sha.startsWith(parsed.shortSha))
  const commit = uniqueCommit(matches, parsed)
  return {
    releaseId: `${parsed.date}-${parsed.shortSha}`,
    tag: parsed.tag,
    commit,
    date: parsed.date,
    shortSha: parsed.shortSha
  }
}

export function resolveLatestRelease(mainCommits, now = new Date()) {
  if (!Array.isArray(mainCommits)) throw new Error('Main commit list must be an array.')
  const normalized = mainCommits.map(sha => String(sha ?? '').trim().toLowerCase()).filter(Boolean)
  if (normalized.length === 0) throw new Error('Main commit list must not be empty.')
  const head = normalized[0]
  const releaseId = formatReleaseId(head, now)
  const resolved = resolveReleaseFromCommits(normalized, releaseId)
  if (resolved.commit !== head) throw new Error('Resolved commit does not match latest main commit.')
  return resolved
}
