import { lstat, readFile, mkdir, open, link, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { atomicWrite } from './project-store'
export interface ResourceEntry { name: string; expectedSha256: string; status: 'ready' | 'missing' | 'unsafe' | 'hash-mismatch'; bytes?: number }
export function resourceReferences(text: string): { name: string; expectedSha256: string }[] {
  const refs = new Map<string,string>()
  function visit(v:any) { if (!v || typeof v!=='object') return
    if(typeof v.file_name==='string' && (v.kind==='FILE'||Object.hasOwn(v,'sha256'))) { if(typeof v.sha256!=='string'||!/^[a-f0-9]{64}$/i.test(v.sha256)) throw new Error('FILE resource has no valid SHA-256.'); if(refs.has(v.file_name)&&refs.get(v.file_name)!==v.sha256) throw new Error('Conflicting FILE resource hashes.'); if([...refs.keys()].some(n=>n!==v.file_name&&n.toLowerCase()===v.file_name.toLowerCase()))throw new Error('Case-colliding resource paths.'); refs.set(v.file_name,v.sha256) }
    for(const child of Object.values(v)) visit(child)
  }
  visit(JSON.parse(text)); if(refs.size>128) throw new Error('At most 128 declared FILE resources can be managed at once.'); return [...refs].map(([name,expectedSha256])=>({name,expectedSha256}))
}
export async function safeResourcePath(root:string,name:string):Promise<string> {
  if (!name || name.length>240 || isAbsolute(name)||name.includes('\\')||name.includes(':')||name.split('/').some(p=>!p||p==='.'||p==='..'||/[<>"|?*\x00-\x1f]/.test(p)||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw new Error('Unsafe resource path.')
  const base=resolve(root), target=resolve(base,name), rel=relative(base,target)
  if(rel.startsWith('..')||isAbsolute(rel)) throw new Error('Resource escapes project directory.')
  // Root and every ancestor must be real directories, not symlinks/junctions.
  let cursor=base
  while(true) { const stat=await lstat(cursor); if(stat.isSymbolicLink()||!stat.isDirectory()) throw new Error('Resource directory contains a link.'); const parent=dirname(cursor); if(parent===cursor) break; cursor=parent }
  cursor=base
  for(const part of name.split('/')) { cursor=join(cursor,part); try {const st=await lstat(cursor); if(st.isSymbolicLink()) throw new Error('Resource path contains a link.')} catch(e) {if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e} }
  return target
}
async function bytesFor(root:string,ref:{name:string;expectedSha256:string}) {
  const path=await safeResourcePath(root,ref.name), stat=await lstat(path)
  if(!stat.isFile()||stat.size>32*1024*1024) throw new Error('Resource must be a regular file at most 32 MiB.')
  const bytes=await readFile(path)
  if(createHash('sha256').update(bytes).digest('hex')!==ref.expectedSha256.toLowerCase()) throw new Error('Resource hash mismatch.')
  return bytes
}
export async function inspectResources(root:string,text:string):Promise<ResourceEntry[]> {
  const result:ResourceEntry[]=[]
  for(const ref of resourceReferences(text)) { try { const bytes=await bytesFor(root,ref); result.push({...ref,status:'ready',bytes:bytes.length}) } catch(e) { result.push({...ref,status:(e as NodeJS.ErrnoException).code==='ENOENT'?'missing':(e as Error).message.includes('hash mismatch')?'hash-mismatch':'unsafe'}) } }
  return result
}
// Called only after OS Save As dialog plus explicit resource-copy consent.
export async function copyResources(source:string,destination:string,text:string) {
  const staged=[]; let total=0
  for(const ref of resourceReferences(text)) { const bytes=await bytesFor(source,ref); total+=bytes.length; if(total>64*1024*1024) throw new Error('Resource copy exceeds 64 MiB transaction limit.'); staged.push({ref,bytes,path:await safeResourcePath(destination,ref.name)}) }
  const created:string[]=[]
  try {
  for(const {ref,bytes,path} of staged) {
    await mkdir(dirname(path),{recursive:true}); await safeResourcePath(destination,ref.name)
    const temporary=join(dirname(path),`.rimeoptics-resource-${randomUUID()}.tmp`)
    try {
      const file=await open(temporary,'wx',0o600); try { await file.writeFile(bytes); await file.sync() } finally {await file.close()}
      if(!(await readFile(temporary)).equals(bytes)) throw new Error('Resource write verification failed.')
      await safeResourcePath(destination,ref.name)
      try { await link(temporary,path); created.push(path) } catch(e) {if((e as NodeJS.ErrnoException).code!=='EEXIST'||!(await readFile(path)).equals(bytes)) throw new Error('Destination resource exists with different bytes; nothing overwritten.')}
    } finally { await unlink(temporary).catch(()=>{}) }
  }
  } catch(e) { for(const path of created.reverse()) await unlink(path).catch(()=>{}); throw e }
  return staged.map(({ref,bytes})=>({...ref,bytes:bytes.length,status:'ready' as const}))
}
export async function writeResourceManifest(root:string,projectName:string,entries:ResourceEntry[],projectBytes?:Buffer,prepared?:Buffer,exclusive=false) {
  const name=`${projectName}.resources.json`, path=await safeResourcePath(root,name)
  const bytes=prepared ?? Buffer.from(JSON.stringify({formatVersion:1,project:projectName,projectSha256:projectBytes?createHash('sha256').update(projectBytes).digest('hex'):undefined,resources:entries},null,2))
  if (!exclusive) { await atomicWrite(path,bytes); return }
  try { await lstat(path); throw new Error('Save As requires a NEW project filename and no existing sidecars.') } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e }
  const temporary=join(dirname(path),`.rimeoptics-manifest-${randomUUID()}.tmp`)
  try { const file=await open(temporary,'wx',0o600); try {await file.writeFile(bytes); await file.sync()} finally {await file.close()}; await safeResourcePath(root,name); await link(temporary,path) } finally {await unlink(temporary).catch(()=>{})}
}

// Import/replace means satisfying an existing declared identity, not silently rebinding
// native JSON. A different hash requires a separate supported native model operation.
export async function importDeclaredResource(root:string,text:string,name:unknown,selected:string) {
  const ref=resourceReferences(text).find(r=>r.name===name)
  if(!ref)throw new Error('Select an existing declared resource mapping.')
  const st=await lstat(selected)
  if(!st.isFile()||st.isSymbolicLink()||st.size>32*1024*1024)throw new Error('Select a regular file at most 32 MiB, not a link.')
  const bytes=await readFile(selected)
  if(createHash('sha256').update(bytes).digest('hex')!==ref.expectedSha256.toLowerCase())throw new Error('Selected bytes do not match the declared native SHA-256; no reference was changed.')
  const path=await safeResourcePath(root,ref.name);await mkdir(dirname(path),{recursive:true});await safeResourcePath(root,ref.name)
  try {const existing=await lstat(path);if(!existing.isFile()||existing.isSymbolicLink())throw new Error('Resource target is not a regular file.')}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
  await atomicWrite(path,bytes)
  return inspectResources(root,text)
}
