export interface PoseEdit { instanceId: string; position: [number, number, number] }
export function validateEdit(value: unknown): PoseEdit {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid pose edit.')
  const v = value as Record<string, unknown>
  if (Object.keys(v).sort().join(',') !== 'instanceId,position' || typeof v.instanceId !== 'string' || !v.instanceId.length || v.instanceId.length > 200 || !Array.isArray(v.position) || v.position.length !== 3 || !v.position.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e9)) throw new Error('Invalid pose edit.')
  return v as unknown as PoseEdit
}
export function poseOperation(edit: PoseEdit) {
  return { op: 'set_component_pose', instance_id: edit.instanceId, position_mm: edit.position }
}
// Lossless semantic comparison: numbers are canonical decimal tokens, never JS doubles.
export function lossless(text: string): any {
  return JSON.parse(text.replace(/"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token => {
    if (token.startsWith('"')) return token
    const [mantissa, exponent = '0'] = token.toLowerCase().split('e')
    const [whole, fraction = ''] = mantissa.split('.')
    let digits = (whole + fraction).replace(/^-/, '').replace(/^0+/, '') || '0'
    let power = BigInt(exponent) - BigInt(fraction.length)
    while (digits.endsWith('0') && digits !== '0') { digits = digits.slice(0, -1); power++ }
    return JSON.stringify({ '$rime-number': `${digits === '0' ? '' : whole.startsWith('-') ? '-' : ''}${digits}e${digits === '0' ? 0 : power}` })
  }))
}
export function sorted(value: any): any {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]))
  return value
}
export function assertEquivalent(before: string, after: string): void {
  if (JSON.stringify(sorted(lossless(before))) !== JSON.stringify(sorted(lossless(after)))) throw new Error('Native inverse changed original content or precision; edit refused.')
}
export function assertOnlyPoseChanged(before: string, after: string, edit: PoseEdit): void {
  const a = lossless(before), b = lossless(after)
  const find = (doc: any) => doc.components?.filter((c: any) => c.instance_id === edit.instanceId)
  const aa = find(a), bb = find(b)
  if (aa?.length !== 1 || bb?.length !== 1 || !aa[0].nominal_pose || !bb[0].nominal_pose) throw new Error('Component identity is not unique or pose is unavailable.')
  bb[0].nominal_pose.position_mm = aa[0].nominal_pose.position_mm
  if (JSON.stringify(sorted(a)) !== JSON.stringify(sorted(b))) throw new Error('Engine changed unrelated content or numeric precision. Edit refused; original retained.')
  const output = JSON.parse(after).components.find((c: any) => c.instance_id === edit.instanceId)
  if (JSON.stringify(output.nominal_pose.position_mm) !== JSON.stringify(edit.position)) throw new Error('Engine did not apply the requested pose.')
}
