export interface QuitEventLike {
  preventDefault(): void
}

export interface QuitCoordinatorDeps {
  abortImmediate: () => void
  cleanupAsync: () => Promise<void>
  requestQuit: () => void
  timeoutMs?: number
}

export interface QuitCoordinator {
  handleBeforeQuit(event: QuitEventLike): void
  readonly isShuttingDown: boolean
  readonly isCleanupComplete: boolean
}

export function createQuitCoordinator(deps: QuitCoordinatorDeps): QuitCoordinator {
  const timeoutMs = Math.max(100, deps.timeoutMs ?? 3000)
  let shuttingDown = false
  let cleanupComplete = false

  return {
    get isShuttingDown() {
      return shuttingDown
    },
    get isCleanupComplete() {
      return cleanupComplete
    },
    handleBeforeQuit(event: QuitEventLike) {
      if (cleanupComplete) {
        return
      }
      event.preventDefault()
      if (shuttingDown) {
        return
      }
      shuttingDown = true

      try {
        deps.abortImmediate()
      } catch {
        // Synchronous abort failure must still allow bounded async cleanup and final quit.
      }

      const boundedCleanup = new Promise<void>(resolve => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(finish, timeoutMs)
        timer.unref?.()
        void Promise.resolve()
          .then(() => deps.cleanupAsync())
          .catch(() => {})
          .then(finish)
      })

      void boundedCleanup.finally(() => {
        cleanupComplete = true
        deps.requestQuit()
      })
    },
  }
}
