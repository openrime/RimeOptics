import { validSensorResult } from './science-shapes'
export type NativeData = Record<string, any>
export function mtfSeries(data: NativeData) {
  if(!validSensorResult(data)) throw new Error('Malformed sensor scientific fields.')
  return (data?.positions ?? []).flatMap((p: NativeData) => (p.fields ?? []).flatMap((f: NativeData) => ['meridional','sagittal'].map(axis => ({
    label: `${f.field_id} · shift ${p.sensor_shift_mm} mm · ${axis}`,
    points: (f.mtf ?? []).map((m: NativeData) => ({ x:m.frequency_cyc_per_mm, quantity:m[axis] }))
  })))) as {label:string;points:{x:number;quantity:NativeData}[]}[]
}
export function quantityText(q: NativeData | undefined): string {
  if(!q) return 'Unavailable'
  return `${q.status ?? 'Unknown'} · ${q.value ?? 'no certified value'} ${q.unit ?? ''} · ${q.cause ?? ''} ${q.reason ?? ''} · convergence ${q.numerical?.converged === true ? 'checked / passed' : q.numerical?.converged === false ? 'not passed' : 'not checked'}`
}
export function mtfPaths(data: NativeData) {
  const series=mtfSeries(data), max=Math.max(1,...series.flatMap(s=>s.points.map(p=>p.x)))
  return series.map(s=>({...s, path:s.points.map(p=>Number.isFinite(p.quantity?.value)?`${50+p.x/max*620},${235-p.quantity.value*200}`:null)}))
}
