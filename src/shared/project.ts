// Byte-preserving project state exposed to the renderer; no filesystem paths.
export interface ProjectSnapshot {
  sessionId: string
  name: string
  text: string
  byteLength: number
  canUndo?: boolean
  canRedo?: boolean
}

export const ENGINE_EXAMPLE_KINDS = [
  'focus',
  'folded',
  'beam_expander',
  'relay_4f',
  'folded_expander',
  'dichroic_routing',
  'polarization',
  'two_beam_interference',
  'two_color_dichroic',
  'dichroic_combiner',
] as const

export type EngineExampleKind = (typeof ENGINE_EXAMPLE_KINDS)[number]
export type ProjectTemplateId = 'sensor_imaging' | EngineExampleKind

export function validateTemplateId(value: unknown): ProjectTemplateId {
  if (value === undefined) return 'beam_expander'
  if (value === 'sensor_imaging' || (typeof value === 'string' && (ENGINE_EXAMPLE_KINDS as readonly string[]).includes(value))) {
    return value as ProjectTemplateId
  }
  throw new Error('Invalid project template.')
}

export function defaultTemplateFilename(template: ProjectTemplateId): string {
  return `${template.replaceAll('_', '-')}.json`
}
