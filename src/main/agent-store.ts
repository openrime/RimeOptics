import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  InMemoryArtifactStore,
  InMemoryLedger,
  InMemorySessionStore,
  isLedgerRecord,
  parseAgentSessionEntry,
  serializeAgentSessionEntry,
  type AgentArtifact,
  type AgentArtifactStore,
  type AgentCheckpoint,
  type AgentSessionEntry,
  type AgentSessionSnapshot,
  type AgentSessionStore,
  type LedgerRecord,
  type RuntimeLedger,
} from 'rimeagent'
import type { AgentSessionSummary } from '../shared/agent'
import { atomicWrite } from './project-store'

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
export const MAX_AGENT_FILE_BYTES = 16 * 1024 * 1024
export const DEFAULT_AGENT_SHARD_BYTES = 4 * 1024 * 1024

const denied = () => new Error('Unsafe agent storage path: symlinks/junctions or paths outside .rimeoptics/agent are not allowed.')

async function assertNoLinks(path: string): Promise<void> {
  const parent = dirname(path)
  if (parent !== path) await assertNoLinks(parent)
  const stat = await lstat(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw denied()
}

export async function assertSafeAgentDirectory(projectDir: string, directory: string): Promise<void> {
  const base = resolve(projectDir), target = resolve(directory)
  const agentRoot = join(base, '.rimeoptics', 'agent')
  const expected = relative(agentRoot, target)
  if (expected === '..' || expected.startsWith('..\\') || expected.startsWith('../') || isAbsolute(expected)) {
    throw denied()
  }
  await assertNoLinks(target)
  const actualBase = await realpath(base), actual = await realpath(target)
  const inside = relative(join(actualBase, '.rimeoptics', 'agent'), actual)
  if (inside === '..' || inside.startsWith('..\\') || inside.startsWith('../') || isAbsolute(inside)) {
    throw denied()
  }
  if (resolve(actual) !== resolve(join(actualBase, relative(base, target)))) {
    throw denied()
  }
}

export async function ensureSafeAgentDirectory(projectDir: string, segments: string[]): Promise<string> {
  const base = resolve(projectDir)
  await assertNoLinks(base)
  let current = base
  for (const part of ['.rimeoptics', 'agent', ...segments]) {
    if (!part || part === '.' || part === '..' || /[/\\]/.test(part)) throw denied()
    await assertNoLinks(current)
    current = join(current, part)
    try {
      await mkdir(current)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    await assertNoLinks(current)
  }
  await assertSafeAgentDirectory(base, current)
  return current
}

export async function assertSafeAgentFile(projectDir: string, filePath: string): Promise<void> {
  await assertSafeAgentDirectory(projectDir, dirname(filePath))
  try {
    const stat = await lstat(filePath)
    if (stat.isSymbolicLink() || !stat.isFile()) throw denied()
    if (stat.size > MAX_AGENT_FILE_BYTES) throw new Error('Agent storage file exceeds 16 MiB safety limit.')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

async function readSafeJson<T>(projectDir: string, filePath: string): Promise<T | null> {
  const base = resolve(projectDir), dir = resolve(dirname(filePath))
  const expected = relative(join(base, '.rimeoptics', 'agent'), dir)
  if (expected === '..' || expected.startsWith('..\\') || expected.startsWith('../') || isAbsolute(expected)) {
    throw denied()
  }
  await assertNoLinks(base)
  let probe = base
  for (const part of relative(base, dir).split(/[\\/]/).filter(Boolean)) {
    probe = join(probe, part)
    try {
      const st = await lstat(probe)
      if (st.isSymbolicLink() || !st.isDirectory()) throw denied()
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }
  await assertSafeAgentFile(projectDir, filePath)
  try {
    const raw = await readFile(filePath, 'utf8')
    return JSON.parse(raw) as T
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

export async function writeSafeJson(projectDir: string, filePath: string, data: unknown, forbiddenSecret?: () => string | undefined): Promise<void> {
  await assertSafeAgentFile(projectDir, filePath)
  const serialized = JSON.stringify(data, null, 2)
  const secret = forbiddenSecret?.()
  if (secret && secret.length >= 8 && serialized.includes(secret)) {
    throw new Error('Refused to persist content containing an active API credential.')
  }
  const bytes = Buffer.from(serialized, 'utf8')
  if (bytes.length > MAX_AGENT_FILE_BYTES) {
    throw new Error('Agent storage file exceeds 16 MiB safety limit.')
  }
  await atomicWrite(filePath, bytes)
}

interface SegmentedArrayManifest {
  formatVersion: 1
  stem: string
  parts: string[]
  partDigests?: string[]
}

function normalizeShardCap(maxShardBytes?: number): number {
  const hardCeiling = MAX_AGENT_FILE_BYTES - 65536
  if (typeof maxShardBytes === 'number' && Number.isFinite(maxShardBytes) && maxShardBytes >= 512) {
    return Math.min(Math.floor(maxShardBytes), hardCeiling)
  }
  return Math.min(DEFAULT_AGENT_SHARD_BYTES, hardCeiling)
}

async function readSegmentedJsonArray<T>(projectDir: string, dir: string, stem: string): Promise<T[] | null> {
  const manifest = await readSafeJson<SegmentedArrayManifest>(projectDir, join(dir, `${stem}.manifest.json`))
  if (manifest !== null) {
    if (manifest.formatVersion !== 1 || manifest.stem !== stem || !Array.isArray(manifest.parts) || manifest.parts.length === 0) {
      throw new Error(`Corrupt segmented agent storage manifest for ${stem}.`)
    }
    const partPattern = new RegExp(`^${stem}\\.part-\\d{4,6}\\.json$`)
    const combined: T[] = []
    for (const partName of manifest.parts) {
      if (typeof partName !== 'string' || !partPattern.test(partName)) {
        throw new Error(`Invalid shard filename in ${stem} manifest.`)
      }
      const chunk = await readSafeJson<T[]>(projectDir, join(dir, partName))
      if (!Array.isArray(chunk)) {
        throw new Error(`Missing or corrupt shard ${partName} for ${stem}.`)
      }
      combined.push(...chunk)
    }
    return combined
  }
  return readSafeJson<T[]>(projectDir, join(dir, `${stem}.json`))
}

async function writeSegmentedJsonArray<T>(
  projectDir: string,
  dir: string,
  stem: string,
  items: readonly T[],
  forbiddenSecret?: () => string | undefined,
  maxShardBytes?: number,
): Promise<void> {
  const shardCap = normalizeShardCap(maxShardBytes)
  const manifestPath = join(dir, `${stem}.manifest.json`)
  const singlePath = join(dir, `${stem}.json`)
  const existingManifest = await readSafeJson<SegmentedArrayManifest>(projectDir, manifestPath)

  if (existingManifest === null) {
    const singleSerialized = JSON.stringify(items, null, 2)
    const singleByteLen = Buffer.byteLength(singleSerialized, 'utf8')
    if (singleByteLen <= shardCap && singleByteLen <= MAX_AGENT_FILE_BYTES) {
      await writeSafeJson(projectDir, singlePath, items, forbiddenSecret)
      return
    }
  }

  const shards: T[][] = []
  let currentShard: T[] = []
  let currentBytes = 4 // "[\n\n]"

  for (const item of items) {
    const itemSerialized = JSON.stringify(item, null, 2)
    const itemBytes = Buffer.byteLength(itemSerialized, 'utf8') + 8
    if (itemBytes + 64 > MAX_AGENT_FILE_BYTES) {
      throw new Error(`Single ${stem} entry exceeds 16 MiB safety limit.`)
    }
    if (currentShard.length > 0 && currentBytes + itemBytes > shardCap) {
      shards.push(currentShard)
      currentShard = [item]
      currentBytes = 4 + itemBytes
    } else {
      currentShard.push(item)
      currentBytes += itemBytes
    }
  }
  if (currentShard.length > 0 || shards.length === 0) {
    shards.push(currentShard)
  }

  if (shards.length > 999999) {
    throw new Error(`Segmented ${stem} storage exceeded maximum shard count.`)
  }

  const parts: string[] = []
  const partDigests: string[] = []
  for (let idx = 0; idx < shards.length; idx++) {
    const partName = `${stem}.part-${String(idx).padStart(4, '0')}.json`
    const partPath = join(dir, partName)
    const shardData = shards[idx]!
    const digest = createHash('sha256').update(JSON.stringify(shardData)).digest('hex')
    const canReuse = existingManifest?.parts?.[idx] === partName && existingManifest?.partDigests?.[idx] === digest
    if (canReuse) {
      const existingCheck = await readSafeJson<T[]>(projectDir, partPath)
      if (!Array.isArray(existingCheck)) {
        await writeSafeJson(projectDir, partPath, shardData, forbiddenSecret)
      }
    } else {
      await writeSafeJson(projectDir, partPath, shardData, forbiddenSecret)
    }
    parts.push(partName)
    partDigests.push(digest)
  }

  const nextManifest: SegmentedArrayManifest = {
    formatVersion: 1,
    stem,
    parts,
    partDigests,
  }
  await writeSafeJson(projectDir, manifestPath, nextManifest, forbiddenSecret)

  if (existingManifest === null) {
    await unlink(singlePath).catch(() => {})
  } else if (Array.isArray(existingManifest.parts) && existingManifest.parts.length > parts.length) {
    for (const stalePart of existingManifest.parts.slice(parts.length)) {
      if (typeof stalePart === 'string' && new RegExp(`^${stem}\\.part-\\d{4,6}\\.json$`).test(stalePart)) {
        await unlink(join(dir, stalePart)).catch(() => {})
      }
    }
  }
}

export function projectStorageKey(projectPath: string): string {
  const name = basename(projectPath)
  const slug = name.replace(/\.json$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'project'
  const digest = createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 12)
  return `${slug}-${digest}`
}

interface PersistedProjectAgentIndex {
  formatVersion: 1
  projectName: string
  scopeId: string
  activeSessionId: string
  sessions: AgentSessionSummary[]
}

function assertSafeId(id: string, label: string): void {
  if (!SAFE_ID.test(id)) throw new TypeError(`Invalid ${label}: ${id}`)
}

function deriveSessionTitle(entries: readonly AgentSessionEntry[], fallback: string): string {
  const firstUser = entries.find(e => e.kind === 'user_message')
  if (firstUser && firstUser.kind === 'user_message') {
    const singleLine = firstUser.content.replace(/\s+/g, ' ').trim()
    if (singleLine) return singleLine.length > 42 ? `${singleLine.slice(0, 42)}…` : singleLine
  }
  return fallback
}

const DEFAULT_RUN_STATE_FLUSH_DELAY_MS = 1500

interface CachedSessionState {
  entries: AgentSessionEntry[]
  serializedEntries: string[]
  entryIds: Set<string>
  checkpoints: AgentCheckpoint[]
  checkpointMap: Map<string, AgentCheckpoint>
  maxCheckpointEntrySeq: number
  exists: boolean
  dirtyEntries: boolean
  flushTimer: ReturnType<typeof setTimeout> | null
}

class FileAgentSessionStore implements AgentSessionStore {
  private tail = Promise.resolve()
  private readonly cache = new Map<string, CachedSessionState>()
  private readonly runStateFlushDelayMs: number

  constructor(
    private readonly projectDir: string,
    private readonly projectSubdir: string[],
    private readonly onIndexUpdate: (sessionId: string, entries: readonly AgentSessionEntry[]) => Promise<void>,
    private readonly forbiddenSecret?: () => string | undefined,
    private readonly maxShardBytes?: number,
    runStateFlushDelayMs = DEFAULT_RUN_STATE_FLUSH_DELAY_MS,
  ) {
    this.runStateFlushDelayMs = Math.max(0, runStateFlushDelayMs)
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work)
    this.tail = next.then(() => undefined, () => undefined)
    return next
  }

  private assertNoForbiddenSecret(serialized: string): void {
    const secret = this.forbiddenSecret?.()
    if (secret && secret.length >= 8 && serialized.includes(secret)) {
      throw new Error('Refused to persist content containing an active API credential.')
    }
  }

  private clearFlushTimer(state: CachedSessionState): void {
    if (state.flushTimer !== null) {
      clearTimeout(state.flushTimer)
      state.flushTimer = null
    }
  }

  private evictSession(sessionId: string): void {
    const existing = this.cache.get(sessionId)
    if (existing) this.clearFlushTimer(existing)
    this.cache.delete(sessionId)
  }

  private scheduleDeferredFlush(sessionId: string, state: CachedSessionState): void {
    if (state.flushTimer !== null) return
    const timer = setTimeout(() => {
      state.flushTimer = null
      void this.serialize(async () => {
        const current = this.cache.get(sessionId)
        if (!current || !current.dirtyEntries) return
        await this.flushEntriesLocked(sessionId, current, false)
      }).catch(() => {
        // Deferred flush failure evicts cache inside flushEntriesLocked; next durable boundary retries/surfaces it.
      })
    }, this.runStateFlushDelayMs)
    timer.unref?.()
    state.flushTimer = timer
  }

  private async flushEntriesLocked(
    sessionId: string,
    state: CachedSessionState,
    updateIndex: boolean,
  ): Promise<void> {
    this.clearFlushTimer(state)
    try {
      const dir = await this.sessionDir(sessionId, true)
      await writeSegmentedJsonArray(
        this.projectDir,
        dir,
        'entries',
        state.serializedEntries,
        this.forbiddenSecret,
        this.maxShardBytes,
      )
      state.dirtyEntries = false
      if (updateIndex) {
        await this.onIndexUpdate(sessionId, state.entries)
      }
    } catch (err) {
      this.evictSession(sessionId)
      throw err
    }
  }

  private async sessionDir(sessionId: string, create = false): Promise<string> {
    assertSafeId(sessionId, 'session id')
    if (create) return ensureSafeAgentDirectory(this.projectDir, [...this.projectSubdir, 'sessions', sessionId])
    const target = join(resolve(this.projectDir), '.rimeoptics', 'agent', ...this.projectSubdir, 'sessions', sessionId)
    try {
      await lstat(target)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return target
      throw e
    }
    await assertSafeAgentDirectory(this.projectDir, target)
    return target
  }

  private async readVerifiedState(sessionId: string): Promise<CachedSessionState> {
    const cached = this.cache.get(sessionId)
    if (cached) return cached

    const dir = await this.sessionDir(sessionId, false)
    const rawEntries = await readSegmentedJsonArray<string>(this.projectDir, dir, 'entries')
    const rawCheckpoints = await readSegmentedJsonArray<AgentCheckpoint>(this.projectDir, dir, 'checkpoints')
    const verifier = new InMemorySessionStore()
    if (rawEntries === null && rawCheckpoints === null) {
      const empty: CachedSessionState = {
        entries: [],
        serializedEntries: [],
        entryIds: new Set(),
        checkpoints: [],
        checkpointMap: new Map(),
        maxCheckpointEntrySeq: 0,
        exists: false,
        dirtyEntries: false,
        flushTimer: null,
      }
      this.cache.set(sessionId, empty)
      return empty
    }
    if (rawEntries !== null && !Array.isArray(rawEntries)) throw new Error('Corrupt persisted session entries.')
    if (rawCheckpoints !== null && !Array.isArray(rawCheckpoints)) throw new Error('Corrupt persisted session checkpoints.')
    const parsedEntries: AgentSessionEntry[] = []
    for (const serialized of rawEntries ?? []) {
      if (typeof serialized !== 'string') throw new Error('Persisted session entry must be a JSON string.')
      const entry = parseAgentSessionEntry(serialized)
      await verifier.append(sessionId, entry)
      parsedEntries.push(entry)
    }
    const checkpoints: AgentCheckpoint[] = []
    for (const cp of rawCheckpoints ?? []) {
      await verifier.saveCheckpoint(cp)
      checkpoints.push(cp)
    }
    const verified = await verifier.load(sessionId)
    const verifiedCheckpoints = await verifier.listCheckpoints(sessionId)
    const finalEntries = verified?.entries ?? parsedEntries
    const finalSerialized = finalEntries.map(item => serializeAgentSessionEntry(item))
    const finalCheckpoints = verifiedCheckpoints.length ? verifiedCheckpoints : checkpoints
    const checkpointMap = new Map<string, AgentCheckpoint>()
    let maxCheckpointEntrySeq = 0
    for (const cp of finalCheckpoints) {
      checkpointMap.set(cp.checkpointId, cp)
      if (cp.entrySeq > maxCheckpointEntrySeq) maxCheckpointEntrySeq = cp.entrySeq
    }
    const state: CachedSessionState = {
      entries: finalEntries,
      serializedEntries: finalSerialized,
      entryIds: new Set(finalEntries.map(e => e.id)),
      checkpoints: finalCheckpoints,
      checkpointMap,
      maxCheckpointEntrySeq,
      exists: true,
      dirtyEntries: false,
      flushTimer: null,
    }
    this.cache.set(sessionId, state)
    return state
  }

  load(sessionId: string): Promise<AgentSessionSnapshot | null> {
    return this.serialize(async () => {
      assertSafeId(sessionId, 'session id')
      const state = await this.readVerifiedState(sessionId)
      if (!state.exists) return null
      return { sessionId, entries: structuredClone(state.entries) }
    })
  }

  append(sessionId: string, entry: AgentSessionEntry): Promise<void> {
    return this.serialize(async () => {
      assertSafeId(sessionId, 'session id')
      const state = await this.readVerifiedState(sessionId)
      // Validate and isolate via rimeagent's authoritative entry serializer/parser in O(1).
      const serialized = serializeAgentSessionEntry(entry)
      const isolated = parseAgentSessionEntry(serialized)
      this.assertNoForbiddenSecret(serialized)
      if (state.entryIds.has(isolated.id)) {
        throw new Error('Duplicate session entry id')
      }

      const lastIdx = state.entries.length - 1
      const lastEntry = lastIdx >= 0 ? state.entries[lastIdx] : undefined
      const canCoalesceTrailingRunState =
        isolated.kind === 'run_state' &&
        lastEntry?.kind === 'run_state' &&
        lastIdx >= state.maxCheckpointEntrySeq &&
        lastEntry.runId === isolated.runId &&
        lastEntry.iteration === isolated.iteration &&
        lastEntry.phase === isolated.phase &&
        lastEntry.activeRoleId === isolated.activeRoleId &&
        lastEntry.checkpointId === isolated.checkpointId &&
        isolated.seq > lastEntry.seq

      if (canCoalesceTrailingRunState) {
        // Coalesce high-frequency streaming cursor updates in-place (O(1), zero blocking fsync per token).
        // Previous checkpoints remain strictly below lastIdx, and recovery only consumes the latest run_state & max seq.
        state.entries[lastIdx] = isolated
        state.serializedEntries[lastIdx] = serialized
        state.entryIds.add(isolated.id)
        state.exists = true
        state.dirtyEntries = true
        this.scheduleDeferredFlush(sessionId, state)
        return
      }

      state.entries.push(isolated)
      state.serializedEntries.push(serialized)
      state.entryIds.add(isolated.id)
      state.exists = true
      state.dirtyEntries = true
      await this.flushEntriesLocked(sessionId, state, isolated.kind !== 'run_state')
    })
  }

  saveCheckpoint(checkpoint: AgentCheckpoint): Promise<void> {
    return this.serialize(async () => {
      if (!checkpoint || typeof checkpoint !== 'object') throw new TypeError('Invalid agent checkpoint')
      assertSafeId(checkpoint.sessionId, 'session id')
      assertSafeId(checkpoint.checkpointId, 'checkpoint id')
      const state = await this.readVerifiedState(checkpoint.sessionId)

      // Validate checkpoint schema via rimeagent's authoritative InMemorySessionStore without O(N) replay.
      const schemaProbe = new InMemorySessionStore()
      await schemaProbe.saveCheckpoint({
        ...checkpoint,
        entrySeq: 0,
        ...(checkpoint.parentId !== undefined ? { parentId: undefined } : {}),
      })
      const isolated = structuredClone(checkpoint)
      if (!Number.isSafeInteger(isolated.entrySeq) || isolated.entrySeq < 0) {
        throw new TypeError('Invalid agent checkpoint')
      }
      if (state.checkpointMap.has(isolated.checkpointId)) {
        throw new Error('Duplicate checkpoint id')
      }
      if (!state.exists && (isolated.entrySeq !== 0 || isolated.parentId !== undefined)) {
        throw new Error('Checkpoint requires an existing session')
      }
      if (isolated.entrySeq > state.entries.length) {
        throw new Error('Checkpoint exceeds session boundary')
      }
      if (isolated.parentId !== undefined) {
        const parent = state.checkpointMap.get(isolated.parentId)
        if (!parent) throw new Error('Checkpoint parent does not exist')
        if (parent.sessionId !== isolated.sessionId) throw new Error('Checkpoint parent belongs to another session')
        if (parent.entrySeq > isolated.entrySeq) throw new Error('Checkpoint precedes its parent boundary')
      }

      const nextCheckpoints = [...state.checkpoints, isolated]
      try {
        const dir = await this.sessionDir(checkpoint.sessionId, true)
        if (!state.exists || state.dirtyEntries) {
          await this.flushEntriesLocked(checkpoint.sessionId, state, false)
        }
        await writeSegmentedJsonArray(this.projectDir, dir, 'checkpoints', nextCheckpoints, this.forbiddenSecret, this.maxShardBytes)
      } catch (err) {
        this.evictSession(checkpoint.sessionId)
        throw err
      }
      state.checkpoints = nextCheckpoints
      state.checkpointMap.set(isolated.checkpointId, isolated)
      if (isolated.entrySeq > state.maxCheckpointEntrySeq) {
        state.maxCheckpointEntrySeq = isolated.entrySeq
      }
      state.exists = true
    })
  }

  listCheckpoints(sessionId: string): Promise<AgentCheckpoint[]> {
    return this.serialize(async () => {
      assertSafeId(sessionId, 'session id')
      const state = await this.readVerifiedState(sessionId)
      return structuredClone(state.checkpoints)
    })
  }

  flush(sessionId?: string): Promise<void> {
    return this.serialize(async () => {
      if (sessionId !== undefined) {
        assertSafeId(sessionId, 'session id')
        const state = this.cache.get(sessionId)
        if (state && state.dirtyEntries) {
          await this.flushEntriesLocked(sessionId, state, false)
        }
        return
      }
      for (const [sid, state] of [...this.cache.entries()]) {
        if (state.dirtyEntries) {
          await this.flushEntriesLocked(sid, state, false)
        } else {
          this.clearFlushTimer(state)
        }
      }
    })
  }

  importBatch(
    sessionId: string,
    incomingEntries: readonly AgentSessionEntry[],
    incomingCheckpoints: readonly AgentCheckpoint[],
  ): Promise<void> {
    return this.serialize(async () => {
      assertSafeId(sessionId, 'session id')
      const state = await this.readVerifiedState(sessionId)
      const verifier = new InMemorySessionStore()
      for (const existing of state.entries) {
        await verifier.append(sessionId, existing)
      }
      for (const existingCp of state.checkpoints) {
        await verifier.saveCheckpoint(existingCp)
      }
      for (const entry of incomingEntries) {
        const serialized = serializeAgentSessionEntry(entry)
        this.assertNoForbiddenSecret(serialized)
        await verifier.append(sessionId, entry)
      }
      for (const cp of incomingCheckpoints) {
        if (!cp || typeof cp !== 'object') throw new TypeError('Invalid agent checkpoint')
        assertSafeId(cp.checkpointId, 'checkpoint id')
        await verifier.saveCheckpoint({ ...cp, sessionId })
      }
      const snapshot = await verifier.load(sessionId)
      const entries = snapshot?.entries ?? []
      const checkpoints = await verifier.listCheckpoints(sessionId)
      const nextSerialized = entries.map(item => serializeAgentSessionEntry(item))
      try {
        const dir = await this.sessionDir(sessionId, true)
        await writeSegmentedJsonArray(
          this.projectDir,
          dir,
          'entries',
          nextSerialized,
          this.forbiddenSecret,
          this.maxShardBytes,
        )
        await writeSegmentedJsonArray(
          this.projectDir,
          dir,
          'checkpoints',
          checkpoints,
          this.forbiddenSecret,
          this.maxShardBytes,
        )
        await this.onIndexUpdate(sessionId, entries)
      } catch (err) {
        this.evictSession(sessionId)
        throw err
      }
      this.clearFlushTimer(state)
      const checkpointMap = new Map<string, AgentCheckpoint>()
      let maxCheckpointEntrySeq = 0
      for (const cp of checkpoints) {
        checkpointMap.set(cp.checkpointId, cp)
        if (cp.entrySeq > maxCheckpointEntrySeq) maxCheckpointEntrySeq = cp.entrySeq
      }
      this.cache.set(sessionId, {
        entries,
        serializedEntries: nextSerialized,
        entryIds: new Set(entries.map(e => e.id)),
        checkpoints,
        checkpointMap,
        maxCheckpointEntrySeq,
        exists: true,
        dirtyEntries: false,
        flushTimer: null,
      })
    })
  }
}

class FileAgentArtifactStore implements AgentArtifactStore {
  private tail = Promise.resolve()

  constructor(
    private readonly projectDir: string,
    private readonly projectSubdir: string[],
    private readonly forbiddenSecret?: () => string | undefined,
  ) {}

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work)
    this.tail = next.then(() => undefined, () => undefined)
    return next
  }

  private async artifactsDir(create = false): Promise<string> {
    if (create) return ensureSafeAgentDirectory(this.projectDir, [...this.projectSubdir, 'artifacts'])
    const target = join(resolve(this.projectDir), '.rimeoptics', 'agent', ...this.projectSubdir, 'artifacts')
    try {
      await lstat(target)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return target
      throw e
    }
    await assertSafeAgentDirectory(this.projectDir, target)
    return target
  }

  put(record: AgentArtifact): Promise<void> {
    return this.serialize(async () => {
      if (!record || typeof record !== 'object') throw new TypeError('Invalid JSON artifact')
      assertSafeId(record.artifactId, 'artifact id')
      assertSafeId(record.sessionId, 'session id')
      const verifier = new InMemoryArtifactStore()
      await verifier.put(record)
      const normalized = (await verifier.get(record.artifactId))!
      const dir = await this.artifactsDir(true)
      const target = join(dir, `${normalized.artifactId}.json`)
      const existing = await readSafeJson<AgentArtifact>(this.projectDir, target)
      if (existing !== null) throw new Error('Duplicate artifact id')
      await writeSafeJson(this.projectDir, target, normalized, this.forbiddenSecret)
    })
  }

  get(artifactId: string): Promise<AgentArtifact | null> {
    return this.serialize(async () => {
      assertSafeId(artifactId, 'artifact id')
      const dir = await this.artifactsDir(false)
      const raw = await readSafeJson<AgentArtifact>(this.projectDir, join(dir, `${artifactId}.json`))
      if (raw === null) return null
      const verifier = new InMemoryArtifactStore()
      await verifier.put(raw)
      return verifier.get(artifactId)
    })
  }

  list(sessionId: string): Promise<AgentArtifact[]> {
    return this.serialize(async () => {
      assertSafeId(sessionId, 'session id')
      const dir = await this.artifactsDir(false)
      let files: string[] = []
      try {
        files = (await readdir(dir)).filter(name => name.endsWith('.json')).sort()
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw e
      }
      const verifier = new InMemoryArtifactStore()
      for (const file of files) {
        const raw = await readSafeJson<AgentArtifact>(this.projectDir, join(dir, file))
        if (raw && raw.sessionId === sessionId) {
          await verifier.put(raw)
        }
      }
      return verifier.list(sessionId)
    })
  }
}

class FileAgentLedger implements RuntimeLedger {
  private tail = Promise.resolve()
  private cachedState: { ledger: InMemoryLedger; records: LedgerRecord[] } | null = null

  constructor(
    private readonly projectDir: string,
    private readonly projectSubdir: string[],
    private readonly forbiddenSecret?: () => string | undefined,
    private readonly maxShardBytes?: number,
  ) {}

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work)
    this.tail = next.then(() => undefined, () => undefined)
    return next
  }

  private async loadVerifiedLedger(createDir = false): Promise<{ ledger: InMemoryLedger; records: LedgerRecord[]; dir: string }> {
    const dir = createDir
      ? await ensureSafeAgentDirectory(this.projectDir, this.projectSubdir)
      : join(resolve(this.projectDir), '.rimeoptics', 'agent', ...this.projectSubdir)
    if (this.cachedState) {
      return { ledger: this.cachedState.ledger, records: this.cachedState.records, dir }
    }
    const raw = await readSegmentedJsonArray<LedgerRecord>(this.projectDir, dir, 'ledger')
    const ledger = new InMemoryLedger()
    if (raw === null) {
      this.cachedState = { ledger, records: [] }
      return { ledger, records: [], dir }
    }
    if (!Array.isArray(raw)) throw new Error('Corrupt persisted agent ledger.')
    const verified: LedgerRecord[] = []
    for (const item of raw) {
      if (!isLedgerRecord(item)) throw new Error('Invalid persisted agent ledger record.')
      await ledger.append(item)
      verified.push(item)
    }
    this.cachedState = { ledger, records: verified }
    return { ledger, records: verified, dir }
  }

  append(record: LedgerRecord): Promise<void> {
    return this.serialize(async () => {
      const state = await this.loadVerifiedLedger(true)
      await state.ledger.append(record)
      const nextRecords = [...state.records, record]
      try {
        await writeSegmentedJsonArray(this.projectDir, state.dir, 'ledger', nextRecords, this.forbiddenSecret, this.maxShardBytes)
      } catch (err) {
        this.cachedState = null
        throw err
      }
      this.cachedState = { ledger: state.ledger, records: nextRecords }
    })
  }

  appendBatch(records: readonly LedgerRecord[]): Promise<void> {
    if (records.length === 0) return Promise.resolve()
    return this.serialize(async () => {
      const state = await this.loadVerifiedLedger(true)
      for (const rec of records) {
        await state.ledger.append(rec)
      }
      const nextRecords = [...state.records, ...records]
      try {
        await writeSegmentedJsonArray(this.projectDir, state.dir, 'ledger', nextRecords, this.forbiddenSecret, this.maxShardBytes)
      } catch (err) {
        this.cachedState = null
        throw err
      }
      this.cachedState = { ledger: state.ledger, records: nextRecords }
    })
  }

  hasExecuted(toolCallId: string): Promise<boolean> {
    return this.serialize(async () => {
      if (!toolCallId || typeof toolCallId !== 'string') throw new TypeError('Invalid tool call id')
      const state = await this.loadVerifiedLedger()
      return state.ledger.hasExecuted(toolCallId)
    })
  }

  getToolExecution(toolCallId: string): Promise<LedgerRecord | null> {
    return this.serialize(async () => {
      if (!toolCallId || typeof toolCallId !== 'string') throw new TypeError('Invalid tool call id')
      const state = await this.loadVerifiedLedger()
      return state.ledger.getToolExecution(toolCallId)
    })
  }

  query(runId: string): Promise<LedgerRecord[]> {
    return this.serialize(async () => {
      assertSafeId(runId, 'run id')
      const state = await this.loadVerifiedLedger()
      return state.ledger.query(runId)
    })
  }

  knownToolCallIds(): Promise<string[]> {
    return this.serialize(async () => {
      const state = await this.loadVerifiedLedger()
      const ids = new Set<string>()
      for (const rec of state.records) {
        const ev = rec.event as { toolCallId?: unknown }
        if (typeof ev?.toolCallId === 'string' && ev.toolCallId.length > 0) {
          ids.add(ev.toolCallId)
        }
      }
      return [...ids]
    })
  }
}

export interface ManagedAgentWorkspaceStores {
  readonly scopeMode: 'workbench' | 'project'
  readonly scopeId: string | null
  readonly projectName: string | null
  readonly projectPath: string | null
  readonly sessionStore: AgentSessionStore
  readonly artifactStore: AgentArtifactStore
  readonly ledger: RuntimeLedger
  getActiveSessionId(): string
  listSessions(): AgentSessionSummary[]
  createNewSession(title?: string): Promise<string>
  selectSession(sessionId: string): Promise<string>
  knownToolCallIds(): Promise<string[]>
  flush?(sessionId?: string): Promise<void>
  importSessionBatch?(
    targetSessionId: string,
    payload: {
      entries: readonly AgentSessionEntry[]
      checkpoints: readonly AgentCheckpoint[]
      ledgerRecords: readonly LedgerRecord[]
      artifacts: readonly AgentArtifact[]
    },
  ): Promise<void>
}

export async function openProjectAgentStores(
  projectPath: string,
  forbiddenSecret?: () => string | undefined,
  options?: { maxShardBytes?: number; runStateFlushDelayMs?: number },
): Promise<ManagedAgentWorkspaceStores> {
  const projectDir = dirname(resolve(projectPath))
  const projectName = basename(projectPath)
  const key = projectStorageKey(projectPath)
  const projectSubdir = ['projects', key]
  const passiveRootDir = join(resolve(projectDir), '.rimeoptics', 'agent', ...projectSubdir)
  const existing = await readSafeJson<PersistedProjectAgentIndex>(projectDir, join(passiveRootDir, 'index.json'))
  let index: PersistedProjectAgentIndex
  if (existing && existing.formatVersion === 1 && SAFE_ID.test(existing.scopeId) && SAFE_ID.test(existing.activeSessionId) && Array.isArray(existing.sessions)) {
    index = existing
  } else {
    const initialSessionId = `sess_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const now = Date.now()
    index = {
      formatVersion: 1,
      projectName,
      scopeId: `proj_${randomUUID().replace(/-/g, '')}`,
      activeSessionId: initialSessionId,
      sessions: [{ sessionId: initialSessionId, title: projectName, updatedAt: now, entryCount: 0 }],
    }
  }

  const persistIndex = async () => {
    const rootDir = await ensureSafeAgentDirectory(projectDir, projectSubdir)
    await writeSafeJson(projectDir, join(rootDir, 'index.json'), index, forbiddenSecret)
  }

  const onIndexUpdate = async (sessionId: string, entries: readonly AgentSessionEntry[]) => {
    const found = index.sessions.find(s => s.sessionId === sessionId)
    const title = deriveSessionTitle(entries, found?.title ?? projectName)
    if (
      found &&
      found.title === title &&
      found.entryCount === entries.length &&
      index.sessions[0]?.sessionId === sessionId
    ) {
      return
    }
    const now = Date.now()
    if (found) {
      found.title = title
      found.updatedAt = now
      found.entryCount = entries.length
    } else {
      index.sessions.unshift({ sessionId, title, updatedAt: now, entryCount: entries.length })
    }
    index.sessions.sort((a, b) => b.updatedAt - a.updatedAt)
    await persistIndex()
  }

  const sessionStore = new FileAgentSessionStore(
    projectDir,
    projectSubdir,
    onIndexUpdate,
    forbiddenSecret,
    options?.maxShardBytes,
    options?.runStateFlushDelayMs,
  )
  const artifactStore = new FileAgentArtifactStore(projectDir, projectSubdir, forbiddenSecret)
  const ledger = new FileAgentLedger(projectDir, projectSubdir, forbiddenSecret, options?.maxShardBytes)

  return {
    scopeMode: 'project',
    scopeId: index.scopeId,
    projectName,
    projectPath: resolve(projectPath),
    sessionStore,
    artifactStore,
    ledger,
    getActiveSessionId: () => index.activeSessionId,
    listSessions: () => index.sessions.map(s => ({ ...s })),
    async createNewSession(title?: string) {
      await sessionStore.flush()
      const sessionId = `sess_${randomUUID().replace(/-/g, '').slice(0, 16)}`
      const now = Date.now()
      index.activeSessionId = sessionId
      index.sessions.unshift({ sessionId, title: title ?? projectName, updatedAt: now, entryCount: 0 })
      await persistIndex()
      return sessionId
    },
    async selectSession(sessionId: string) {
      assertSafeId(sessionId, 'session id')
      if (!index.sessions.some(s => s.sessionId === sessionId)) {
        throw new Error('Unknown project Agent session.')
      }
      await sessionStore.flush()
      index.activeSessionId = sessionId
      await persistIndex()
      return sessionId
    },
    flush: sessionId => sessionStore.flush(sessionId),
    async knownToolCallIds() {
      const ids = new Set<string>(await ledger.knownToolCallIds())
      const activeSnap = await sessionStore.load(index.activeSessionId).catch(() => null)
      for (const entry of activeSnap?.entries ?? []) {
        if (entry.kind === 'assistant_message') {
          for (const tc of entry.toolCalls ?? []) {
            if (tc.id) ids.add(tc.id)
          }
        } else if (entry.kind === 'tool_call' || entry.kind === 'tool_result') {
          if (entry.toolCallId) ids.add(entry.toolCallId)
        }
      }
      return [...ids]
    },
    async importSessionBatch(targetSessionId, payload) {
      for (const art of payload.artifacts) {
        await artifactStore.put({ ...art, sessionId: targetSessionId })
      }
      await sessionStore.importBatch(targetSessionId, payload.entries, payload.checkpoints)
      await ledger.appendBatch(payload.ledgerRecords)
    },
  }
}

export function createInMemoryWorkbenchStores(): ManagedAgentWorkspaceStores {
  const sessionStore = new InMemorySessionStore()
  const artifactStore = new InMemoryArtifactStore()
  const ledger = new InMemoryLedger()
  let activeSessionId = `wb_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const sessions: AgentSessionSummary[] = [
    { sessionId: activeSessionId, title: 'Workbench', updatedAt: Date.now(), entryCount: 0 },
  ]

  const wrappedSessionStore: AgentSessionStore = {
    load: id => sessionStore.load(id),
    async append(id, entry) {
      await sessionStore.append(id, entry)
      const snap = await sessionStore.load(id)
      const entries = snap?.entries ?? []
      const item = sessions.find(s => s.sessionId === id)
      const title = deriveSessionTitle(entries, item?.title ?? 'Workbench')
      if (item) {
        item.title = title
        item.updatedAt = Date.now()
        item.entryCount = entries.length
      } else {
        sessions.unshift({ sessionId: id, title, updatedAt: Date.now(), entryCount: entries.length })
      }
    },
    saveCheckpoint: cp => sessionStore.saveCheckpoint(cp),
    listCheckpoints: id => sessionStore.listCheckpoints(id),
  }

  return {
    scopeMode: 'workbench',
    scopeId: null,
    projectName: null,
    projectPath: null,
    sessionStore: wrappedSessionStore,
    artifactStore,
    ledger,
    getActiveSessionId: () => activeSessionId,
    listSessions: () => sessions.map(s => ({ ...s })),
    async createNewSession(title = 'Workbench') {
      activeSessionId = `wb_${randomUUID().replace(/-/g, '').slice(0, 16)}`
      sessions.unshift({ sessionId: activeSessionId, title, updatedAt: Date.now(), entryCount: 0 })
      return activeSessionId
    },
    async selectSession(sessionId: string) {
      assertSafeId(sessionId, 'session id')
      if (!sessions.some(s => s.sessionId === sessionId)) {
        throw new Error('Unknown workbench Agent session.')
      }
      activeSessionId = sessionId
      return activeSessionId
    },
    async knownToolCallIds() {
      const ids = new Set<string>()
      for (const summary of sessions) {
        const snap = await sessionStore.load(summary.sessionId).catch(() => null)
        for (const entry of snap?.entries ?? []) {
          if (entry.kind === 'assistant_message') {
            for (const tc of entry.toolCalls ?? []) {
              if (tc.id) ids.add(tc.id)
            }
          } else if (entry.kind === 'tool_call' || entry.kind === 'tool_result') {
            if (entry.toolCallId) ids.add(entry.toolCallId)
          }
          if (entry.kind === 'run_started') {
            for (const rec of await ledger.query(entry.runId)) {
              const ev = rec.event as { toolCallId?: unknown }
              if (typeof ev?.toolCallId === 'string' && ev.toolCallId.length > 0) ids.add(ev.toolCallId)
            }
          }
        }
      }
      return [...ids]
    },
  }
}
