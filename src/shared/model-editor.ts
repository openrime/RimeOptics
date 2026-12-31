// Renderer intents, never arbitrary JSON addresses or engine operations.
export type ModelEdit = ModelIntent & { configurationId?: string }
export type ModelIntent =
  | { kind: 'surface'; instanceId: string; modelId: string; surfaceId: string; field: 'radius_mm' | 'vertex_z_mm' | 'clear_radius_mm' | 'conic'; value: string; scope: 'all' | 'instance' }
  | { kind: 'asphere'; instanceId: string; modelId: string; surfaceId: string; coefficients: string[]; scope: 'all' }
  | { kind: 'surfaceStructure'; instanceId: string; modelId: string; surfaceId: string; action: 'insertAfter' | 'delete'; scope: 'all' }
  | { kind: 'lifecycle'; entity: 'source' | 'observation'; id: string; action: 'duplicate' | 'remove'; newId: string }
  | { kind: 'componentPose'; instanceId: string; field: 'x' | 'y' | 'z'; value: string }
  | { kind: 'medium'; instanceId: string; modelId: string; gap: number; materialId: string; scope: 'all' | 'instance' }
  | { kind: 'source'; instanceId: string; field: 'wavelength_nm' | 'power_w'; value: string }
  | { kind: 'observation'; observationId: string; field: 'x' | 'y' | 'z' | 'half_width_mm' | 'half_height_mm' | 'radius_mm'; value: string }
  | { kind: 'aperture'; field: 'value' | 'entrance_pupil_z_mm' | 'primary_wavelength_nm'; value: string }
  | { kind: 'catalog'; instanceId: string }
export const surfaceFields = ['radius_mm', 'vertex_z_mm', 'clear_radius_mm', 'conic'] as const
export function reachableModels(doc: any, root: string): string[] {
  const result: string[] = []
  const visit = (id: string) => { if (result.includes(id)) return; result.push(id); const m = doc.optical_models?.find((m: any) => m.model_id === id); for (const member of m?.model?.members ?? []) visit(member.model_id) }
  if (root) visit(root)
  return result
}
