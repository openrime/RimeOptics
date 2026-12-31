import { useI18n } from './i18n'
import { validSensorResult } from '../shared/science-shapes'
import { mtfPaths, type NativeData } from '../shared/sensor'
import type { SensorRequest } from '../main/science'
export const defaultSensor: SensorRequest = {
  spectrum:[{wavelength_nm:486.13,weight:.25},{wavelength_nm:587.56,weight:.5},{wavelength_nm:656.27,weight:.25}],reference_wavelength_nm:587.56,
  fields:[{field_id:'axis',angle_deg:0,azimuth_deg:0},{field_id:'right',angle_deg:5,azimuth_deg:0},{field_id:'left',angle_deg:5,azimuth_deg:180}],
  frequencies_cyc_per_mm:[10,20,30,40,50],pupil_samples:[65,129],convergence:{mtf_absolute:.005,relative_illumination_absolute:.01}
}
export function SensorEditor({value,onChange}:{value:SensorRequest;onChange:(v:SensorRequest)=>void}) {
 const { t } = useI18n()

  const set=(v:Partial<SensorRequest>)=>onChange({...value,...v})
  return <fieldset><legend>{t('sensor.title')} </legend><p>{t('sensor.help')} </p>
    <table><caption>{t('sensor.spectrum')} </caption><thead><tr><th>{t('sensor.wavelength')} </th><th>{t('sensor.weight')} </th><th/></tr></thead><tbody>{value.spectrum.map((s,i)=><tr key={i}>{(['wavelength_nm','weight'] as const).map(k=><td key={k}><input aria-label={t('sensor.spectrumLabel', { index: i + 1, field: k })} type="number" value={s[k]} onChange={e=>set({spectrum:value.spectrum.map((x,j)=>i===j?{...x,[k]:Number(e.target.value)}:x)})}/></td>)}<td><button disabled={value.spectrum.length===1} onClick={()=>set({spectrum:value.spectrum.filter((_,j)=>j!==i)})}>{t('sensor.removeColor')} </button></td></tr>)}</tbody></table><button disabled={value.spectrum.length>=8} onClick={()=>set({spectrum:[...value.spectrum,{wavelength_nm:550,weight:1}]})}>{t('sensor.addColor')} </button>
    <label>{t('sensor.reference')} <input type="number" value={value.reference_wavelength_nm} onChange={e=>set({reference_wavelength_nm:Number(e.target.value)})}/></label>
    <table><caption>{t('sensor.fields')} </caption><thead><tr><th>{t('sensor.identity')} </th><th>{t('sensor.angle')} </th><th>{t('sensor.azimuth')} </th><th/></tr></thead><tbody>{value.fields.map((f,i)=><tr key={i}>{(['field_id','angle_deg','azimuth_deg'] as const).map(k=><td key={k}><input aria-label={t('sensor.fieldLabel', { index: i + 1, field: k })} type={k==='field_id'?'text':'number'} value={f[k]} onChange={e=>set({fields:value.fields.map((x,j)=>i===j?{...x,[k]:k==='field_id'?e.target.value:Number(e.target.value)}:x)})}/></td>)}<td><button disabled={value.fields.length===1} onClick={()=>set({fields:value.fields.filter((_,j)=>j!==i)})}>{t('sensor.removeField')} </button></td></tr>)}</tbody></table><button disabled={value.fields.length>=16} onClick={()=>set({fields:[...value.fields,{field_id:`field-${value.fields.length+1}`,angle_deg:5,azimuth_deg:90}]})}>{t('sensor.addField')} </button>
    {(['frequencies_cyc_per_mm','pupil_samples'] as const).map(k=><label key={k}>{k==='pupil_samples'?t('sensor.densities'):t('sensor.grid')}<input aria-label={t(k === 'pupil_samples' ? 'sensor.densities' : 'sensor.grid')} key={JSON.stringify(value[k])+'grid'} defaultValue={value[k].join(', ')} onBlur={e=>set({[k]:e.target.value.split(',').map(x=>Number(x.trim()))})}/></label>)}
    <label><input type="checkbox" checked={!!value.convergence} onChange={e=>set({convergence:e.target.checked?{mtf_absolute:.005,relative_illumination_absolute:.01}:undefined})}/>{t('sensor.convergence')} </label>{value.convergence&&(['mtf_absolute','relative_illumination_absolute'] as const).map(k=><label key={k}>{t('sensor.tolerance', { field: k })}<input type="number" step="0.001" value={value.convergence![k]} onChange={e=>set({convergence:{...value.convergence!,[k]:Number(e.target.value)}})}/></label>)}<p>{t('sensor.convergenceHelp')} </p>
  </fieldset>
}
export function SensorResult({data}:{data:NativeData}) {
 const { t } = useI18n()

 if(!validSensorResult(data))return <p className="warning">{t('sensor.badData')} </p>
 const quantityText = (q: NativeData | undefined) => !q ? t('common.unavailable') : t('sensor.quantityText', {
   status: q.status ?? t('common.unknown'), value: q.value ?? t('sensor.noCertifiedValue'), unit: q.unit ?? '', cause: q.cause ?? '', reason: q.reason ?? '',
   convergence: t(q.numerical?.converged === true ? 'sensor.passed' : q.numerical?.converged === false ? 'sensor.notPassed' : 'sensor.notChecked')
 })
 const labels = (data.positions ?? []).flatMap((p: NativeData) => (p.fields ?? []).flatMap((f: NativeData) => (['meridional', 'sagittal'] as const).map(axis => t('sensor.seriesLabel', { id: f.field_id, shift: p.sensor_shift_mm, axis: t(axis === 'meridional' ? 'sensor.meridional' : 'sensor.sagittal') }))))
 const series=mtfPaths(data).map((s, i) => ({ ...s, label: labels[i] })), maxFrequency=Math.max(1,...series.flatMap(s=>s.points.map(p=>p.x))), colors=['#1683b0','#c57921','#9273ce','#379976']
 return <><h3>{t('sensor.mtfTitle')} </h3><p>{data.model?.description ?? t('sensor.modelFallback')}</p><p>{t('sensor.focalLength')} {quantityText(data.focal_length)}<br/>{t('sensor.fNumber')} {quantityText(data.f_number)}</p><svg className="mtf-plot" viewBox="0 0 720 270" aria-label={t('sensor.curves')}><path d="M50 35V235H690" stroke="currentColor" fill="none"/><text x="20" y="40">1</text><text x="20" y="235">0</text>{[0,.25,.5,.75,1].map(t=><text key={t} x={50+t*620} y="250" textAnchor="middle">{(t*maxFrequency).toFixed(1)}</text>)}<text x="220" y="268">{t('sensor.frequency')} </text>{series.map((s,i)=><g key={s.label} stroke={colors[i%4]} fill={colors[i%4]}>{s.path.map((p,j)=>p?<g key={j}><circle cx={p.split(',')[0]} cy={p.split(',')[1]} r="3"><title>{s.label} · {s.points[j].x} cyc/mm · {quantityText(s.points[j].quantity)}</title></circle>{j>0&&s.path[j-1]&&<path d={`M${s.path[j-1]} L${p}`} fill="none" strokeDasharray={i%2?'5 3':undefined}/>}</g>:null)}</g>)}</svg><p>{t('sensor.curveHelp')} </p>
 <table className="science-table"><thead><tr><th>{t('sensor.fieldPosition')} </th><th>cyc/mm</th><th>{t('sensor.quantity')} </th><th>{t('sensor.readings')} </th></tr></thead><tbody>{series.flatMap((s,i)=>s.points.map((p,j)=><tr key={`${i}/${j}`}><td style={{color:colors[i%4]}}>{s.label}</td><td>{p.x}</td><td>{quantityText(p.quantity)}</td><td>{JSON.stringify(p.quantity?.numerical)}</td></tr>))}</tbody></table>
 {(data.positions??[]).map((p:NativeData,i:number)=><section key={i}><h4>{t('sensor.shift', { shift: p.sensor_shift_mm })}</h4>{(p.fields??[]).map((f:NativeData)=><p key={f.field_id}><strong>{f.field_id}</strong> {t('sensor.illumination', { value: quantityText(f.relative_illumination) })}<br/>{t('sensor.distortion', { value: quantityText(f.distortion?.measured_focal_length) })}</p>)}</section>)}</>
}
