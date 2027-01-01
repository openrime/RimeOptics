export interface ResourcePreview { token:string; kind:'lens'|'case'|'import'; native:string; sha256:string; details:unknown; notices:unknown }

export const LENS_RANGE_FACTS = [
  'first_order.effective_focal_length_mm',
  'aperture.entrance_pupil_f_number',
  'first_order.total_track_mm',
  'first_order.back_focal_length_mm',
  'spectrum.primary_wavelength_nm',
  'image_format.image_circle_diameter_mm',
] as const
export type LensRangeFact = (typeof LENS_RANGE_FACTS)[number]
export interface LensRangeFilter { fact: LensRangeFact; min?: number; max?: number }
export const LENS_SORT_ORDERS = ['relevance', 'efl_asc', 'efl_desc', 'fnum_asc', 'ttl_asc'] as const
export type LensSortOrder = (typeof LENS_SORT_ORDERS)[number]

export interface LensSearchRequest {
  kind: 'search'
  filters: string[]
  where: string[]
  query?: string
  ranges?: LensRangeFilter[]
  targetEfl?: { value: number; tolerance?: number } | null
  sort?: LensSortOrder
  includeUnconfirmed?: boolean
  cursor?: string | null
}

export type InteropRequest =
 | {kind:'discover'}
 | LensSearchRequest
 | {kind:'inspect'; id:string; configuration:string|null}
 | {kind:'case'; id:string}
 | {kind:'copy'; token:string}
 | {kind:'saveNative'; token:string}
 | {kind:'import'}
 | {kind:'export'; format:'zmx'|'manufacturing'|'tolerance-report'; configuration:string|null; toleranceTaskId?:string; sensitivityTaskId?:string}

export function validateInterop(v:any):InteropRequest {
 if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('Invalid interop request.')
 const keys:Record<string,string[]>={discover:['kind'],search:['kind','filters','where'],inspect:['kind','id','configuration'],case:['kind','id'],copy:['kind','token'],saveNative:['kind','token'],import:['kind'],export:['kind','format','configuration']}
 const optionalKeys:Record<string,string[]>={search:['query','ranges','targetEfl','sort','includeUnconfirmed','cursor'],export:['toleranceTaskId','sensitivityTaskId']}
 if(!keys[v.kind])throw new Error('Invalid interop schema.')
 const required=keys[v.kind],allowed=new Set([...required,...(optionalKeys[v.kind]??[])])
 if(required.some(k=>!(k in v))||Object.keys(v).some(k=>!allowed.has(k)))throw new Error('Invalid interop schema.')
 const text=(s:any)=>typeof s==='string'&&s.length<=512&&!/[\x00-\x1f]/.test(s)
 if('configuration'in v&&v.configuration!==null&&(!text(v.configuration)||v.configuration.startsWith('-')))throw new Error('Invalid configuration.')
 if('id'in v&&(!text(v.id)||! /^[a-z0-9][a-z0-9-]{0,100}$/.test(v.id)))throw new Error('Invalid resource ID.')
 if((v.kind==='copy'||v.kind==='saveNative')&&(!text(v.token)||! /^[a-f0-9-]{36}$/.test(v.token)))throw new Error('Invalid preview token.')
 if(v.kind==='export'){
  if(!['zmx','manufacturing','tolerance-report'].includes(v.format))throw new Error('Invalid export format.')
  for(const tk of ['toleranceTaskId','sensitivityTaskId'] as const){
   if(v[tk]!==undefined&&(typeof v[tk]!=='string'||!/^[a-f0-9-]{36}$/.test(v[tk])))throw new Error(`Invalid ${tk}.`)
  }
 }
 if(v.kind==='search'){
  if(![v.filters,v.where].every(a=>Array.isArray(a)&&a.length<=8&&a.every(s=>text(s)&&s.length>0&&!s.startsWith('-'))))throw new Error('Invalid bounded search criteria.')
  if(v.query!==undefined&&(typeof v.query!=='string'||v.query.length>200||/[\x00-\x1f]/.test(v.query)))throw new Error('Invalid search keyword.')
  if(v.includeUnconfirmed!==undefined&&typeof v.includeUnconfirmed!=='boolean')throw new Error('Invalid unconfirmed flag.')
  if(v.sort!==undefined&&(typeof v.sort!=='string'||!(LENS_SORT_ORDERS as readonly string[]).includes(v.sort)))throw new Error('Invalid sort order.')
  if(v.cursor!==undefined&&v.cursor!==null&&(typeof v.cursor!=='string'||v.cursor.length===0||v.cursor.length>512||!/^[A-Za-z0-9+/=_-]+$/.test(v.cursor)))throw new Error('Invalid pagination cursor.')
  if(v.targetEfl!==undefined&&v.targetEfl!==null){
   if(typeof v.targetEfl!=='object'||Array.isArray(v.targetEfl)||Object.keys(v.targetEfl).some(k=>k!=='value'&&k!=='tolerance')||typeof v.targetEfl.value!=='number'||!Number.isFinite(v.targetEfl.value)||v.targetEfl.value<=0||v.targetEfl.value>1e6)throw new Error('Invalid target focal length.')
   if(v.targetEfl.tolerance!==undefined&&(typeof v.targetEfl.tolerance!=='number'||!Number.isFinite(v.targetEfl.tolerance)||v.targetEfl.tolerance<=0||v.targetEfl.tolerance>1e6))throw new Error('Invalid target tolerance.')
  }
  if(v.ranges!==undefined){
   if(!Array.isArray(v.ranges)||v.ranges.length>8)throw new Error('Invalid range filters.')
   for(const r of v.ranges){
    if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).some(k=>k!=='fact'&&k!=='min'&&k!=='max')||typeof r.fact!=='string'||!(LENS_RANGE_FACTS as readonly string[]).includes(r.fact))throw new Error('Invalid range filter schema.')
    const hasMin=r.min!==undefined,hasMax=r.max!==undefined
    if(!hasMin&&!hasMax)throw new Error('Range filter requires min or max.')
    if(hasMin&&(typeof r.min!=='number'||!Number.isFinite(r.min)||Math.abs(r.min)>1e6))throw new Error('Invalid range minimum.')
    if(hasMax&&(typeof r.max!=='number'||!Number.isFinite(r.max)||Math.abs(r.max)>1e6))throw new Error('Invalid range maximum.')
    if(hasMin&&hasMax&&r.min>r.max)throw new Error('Range minimum exceeds maximum.')
   }
  }
 }
 return v
}
