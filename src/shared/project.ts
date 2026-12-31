// Byte-preserving project state exposed to the renderer; no filesystem paths.
export interface ProjectSnapshot {
  sessionId: string
  name: string
  text: string
  byteLength: number
  canUndo?: boolean
  canRedo?: boolean
}
