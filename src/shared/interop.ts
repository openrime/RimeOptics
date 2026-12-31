export interface ResourcePreview { token:string; kind:'lens'|'case'|'import'; native:string; sha256:string; details:unknown; notices:unknown }
export type InteropRequest =
 | {kind:'discover'}
 | {kind:'search'; filters:string[]; where:string[]}
 | {kind:'inspect'; id:string; configuration:string|null}
 | {kind:'case'; id:string}
 | {kind:'copy'; token:string}
 | {kind:'saveNative'; token:string}
 | {kind:'import'}
 | {kind:'export'; format:'zmx'|'manufacturing'; configuration:string|null}
export function validateInterop(v:any):InteropRequest {
 if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('Invalid interop request.')
 const keys:Record<string,string[]>={discover:['kind'],search:['kind','filters','where'],inspect:['kind','id','configuration'],case:['kind','id'],copy:['kind','token'],saveNative:['kind','token'],import:['kind'],export:['kind','format','configuration']}
 if(!keys[v.kind]||Object.keys(v).length!==keys[v.kind].length||Object.keys(v).some(k=>!keys[v.kind].includes(k)))throw new Error('Invalid interop schema.')
 const text=(s:any)=>typeof s==='string'&&s.length<=512&&!/[\x00-\x1f]/.test(s)
 if('configuration'in v&&v.configuration!==null&&(!text(v.configuration)||v.configuration.startsWith('-')))throw new Error('Invalid configuration.')
 if('id'in v&&(!text(v.id)||! /^[a-z0-9][a-z0-9-]{0,100}$/.test(v.id)))throw new Error('Invalid resource ID.')
 if(v.kind==='copy'&&(!text(v.token)||! /^[a-f0-9-]{36}$/.test(v.token)))throw new Error('Invalid preview token.')
 if(v.kind==='export'&&!['zmx','manufacturing'].includes(v.format))throw new Error('Invalid export format.')
 if(v.kind==='search'&&![v.filters,v.where].every(a=>Array.isArray(a)&&a.length<=8&&a.every(s=>text(s)&&s.length>0&&!s.startsWith('-'))))throw new Error('Invalid bounded search criteria.')
 return v
}
