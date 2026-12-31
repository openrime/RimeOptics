type RecordValue = Record<string, unknown>
function record(value: unknown): RecordValue { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {} }
function label(value: unknown, fallback: string): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : fallback
}
export interface PoseRow { id: string; description: string; editable: boolean; values: string[] }
export function projectPoses(document: unknown, readOnlyLabel = 'Native component (read-only)'): PoseRow[] {
  const doc = record(document)
  if (doc.schema !== 'opensci.project' || doc.project_schema_version !== '2.0' || !Array.isArray(doc.components)) return []
  const components = doc.components.map(record)
  return components.slice(0, 200).map((component, index) => {
    const id = component.instance_id, position = record(component.nominal_pose).position_mm
    const editable = typeof id === 'string' && id.length > 0 && components.filter(c => c.instance_id === id).length === 1 && Array.isArray(position) && position.length === 3 && position.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e9)
    return { id: label(id, String(index)), description: label(record(component.product).optical_sku ?? record(component.source_model).model_kind ?? component.optical_role, readOnlyLabel), editable, values: editable ? (position as number[]).map(String) : ['', '', ''] }
  })
}
