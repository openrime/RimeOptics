import type { ProjectBridge, ServiceResult } from '../shared/contracts'

// Share only in-flight reads, independently for every bridge/session pair.
export function historyReader() {
  const pending = new WeakMap<ProjectBridge, Map<string, Promise<ServiceResult>>>()
  return (bridge: ProjectBridge, session: string): Promise<ServiceResult> => {
    let sessions = pending.get(bridge)
    const existing = sessions?.get(session)
    if (existing) return existing

    if (!sessions) {
      sessions = new Map()
      pending.set(bridge, sessions)
    }

    const promise = bridge.history()
    sessions.set(session, promise)
    void promise.finally(() => {
      if (sessions?.get(session) === promise) sessions.delete(session)
    }).catch(() => {})
    return promise
  }
}
