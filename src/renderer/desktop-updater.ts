import type { ProjectBridge } from '../shared/contracts'
import type { AppUpdateCheckResult, AppUpdateInfo, UpdateProgress } from '../shared/release-advisory'

export type { UpdateProgress } from '../shared/release-advisory'

export type UpdatePhase =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error'

export interface DesktopUpdate {
  version: string
  openRelease(): Promise<void>
  installer?: {
    download(onProgress: (progress: UpdateProgress) => void): Promise<void>
    install(): Promise<void>
  }
}

export interface UpdateBackend {
  currentVersion: string
  check(): Promise<DesktopUpdate | null>
}

export interface UpdateState {
  phase: UpdatePhase
  currentVersion: string
  version?: string
  error?: string
  aboutOpen: boolean
  canInstall: boolean
  progress?: UpdateProgress
}

/** Shared update lifecycle; the Electron main process owns installer bytes and process handoff. */
export function createDesktopUpdater() {
  let backend: UpdateBackend | undefined
  let update: DesktopUpdate | null = null
  let started = false
  let pending: Promise<void> | undefined
  let state: UpdateState = {
    phase: 'unsupported',
    currentVersion: '',
    aboutOpen: false,
    canInstall: false,
  }
  const listeners = new Set<() => void>()
  const set = (patch: Partial<UpdateState>) => {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }
  const run = (operation: () => Promise<void>, recovery?: UpdatePhase) => {
    if (pending) return pending
    pending = operation()
      .catch(() =>
        set({
          phase: recovery ?? (update ? 'available' : 'error'),
          error: 'update_failed',
          progress: undefined,
        }),
      )
      .finally(() => {
        pending = undefined
      })
    return pending
  }
  const check = () =>
    run(async () => {
      if (!backend) return
      if (state.phase === 'ready' || state.phase === 'installing') return
      set({ phase: 'checking', error: undefined })
      const candidate = await backend.check()
      update = candidate
      set({
        phase: update ? 'available' : 'current',
        version: update?.version,
        canInstall: Boolean(update?.installer),
      })
    })
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setCurrentVersion: (currentVersion: string) => set({ currentVersion }),
    configure(value: UpdateBackend) {
      if (!backend) {
        backend = value
        set({ phase: 'idle', currentVersion: value.currentVersion })
      }
    },
    start() {
      if (!started && backend) {
        started = true
        void check()
      }
    },
    check,
    download: () =>
      run(async () => {
        if (!update?.installer || state.phase !== 'available') return
        set({ phase: 'downloading', error: undefined, progress: undefined })
        await update.installer.download(progress => set({ progress }))
        set({ phase: 'ready', progress: undefined })
      }),
    install: () =>
      run(async () => {
        if (!update?.installer || state.phase !== 'ready') return
        set({ phase: 'installing', error: undefined })
        await update.installer.install()
      }, 'ready'),
    setAboutOpen: (aboutOpen: boolean) => {
      if (!aboutOpen && state.phase === 'installing') return
      set({ aboutOpen })
    },
    openRelease: () =>
      run(async () => {
        if (update) {
          const phase = state.phase
          set({ error: undefined })
          try {
            await update.openRelease()
          } catch {
            set({ phase, error: 'update_failed' })
          }
        }
      }),
  }
}

export type DesktopUpdaterInstance = ReturnType<typeof createDesktopUpdater>

export const desktopUpdater = createDesktopUpdater()

export async function connectDesktopUpdater(
  bridge: ProjectBridge | undefined,
  service: DesktopUpdaterInstance = desktopUpdater,
): Promise<void> {
  if (!bridge?.appUpdate) return
  const infoRes = await bridge.appUpdate({ kind: 'info' })
  if (infoRes.status !== 'ok' || !infoRes.value) return
  const info = infoRes.value as AppUpdateInfo
  service.setCurrentVersion(info.currentVersion)
  if (!info.supported) return
  service.configure({
    currentVersion: info.currentVersion,
    async check() {
      const res = await bridge.appUpdate({ kind: 'check' })
      if (res.status !== 'ok') throw new Error(res.message)
      const { offer } = res.value as AppUpdateCheckResult
      if (!offer) return null
      return {
        version: offer.version,
        async openRelease() {
          const openRes = await bridge.appUpdate({ kind: 'openRelease', version: offer.version })
          if (openRes.status !== 'ok') throw new Error(openRes.message)
        },
        installer: offer.canInstall
          ? {
              async download(onProgress) {
                const off = bridge.onAppUpdateEvent?.(packet => {
                  if (packet.kind === 'progress') onProgress(packet.progress)
                })
                try {
                  const dlRes = await bridge.appUpdate({ kind: 'download', version: offer.version })
                  if (dlRes.status !== 'ok') throw new Error(dlRes.message)
                } finally {
                  off?.()
                }
              },
              async install() {
                const instRes = await bridge.appUpdate({ kind: 'install', version: offer.version })
                if (instRes.status !== 'ok') throw new Error(instRes.message)
              },
            }
          : undefined,
      }
    },
  })
  service.start()
}
