import { readNotices } from './resource-notices'
import { mkdir, readFile, readdir, lstat, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { safeResourcePath, copyResources, resourceReferences, inspectResources, writeResourceManifest } from './project-resources'
import { inspectBytes, atomicWrite, assertNewProjectDestination } from './project-store'
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
// Directory package, not a zip: no extraction or arbitrary archive paths. Publish one
// new directory atomically, never merge with or overwrite an existing destination.
export async function exportPortable(source:string, bytes:Buffer, destination:string, projectName?:string) {
  const text=inspectBytes(bytes), parent=dirname(destination), name=basename(destination)
  await safeResourcePath(parent,name)
  try {await lstat(destination);throw new Error('Choose a NEW package directory.')} catch(e) {if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
  const stage=join(parent,`.rimeoptics-package-${randomUUID()}`);await mkdir(stage)
  try {
    const entries:{path:string;sha256:string;bytes:number}[]=[]
    const write=async(path:string,data:Buffer)=>{const file=await safeResourcePath(stage,path);await mkdir(dirname(file),{recursive:true});await atomicWrite(file,data);entries.push({path,sha256:hash(data),bytes:data.length})}
    // Native input and its declared resource paths remain byte-identical.
    if(resourceReferences(text).some(r=>r.name.toLowerCase()==='project.json'))throw new Error('Resource conflicts with package native input.')
    await mkdir(join(stage,'design'))
    await copyResources(source,join(stage,'design'),text)
    await write('design/project.json',bytes)
    if(projectName) {const notices=await readNotices(join(source,projectName));if(notices)await write('design/project.json.notices.json',notices)}
    for(const r of resourceReferences(text)) {const b=await readFile(await safeResourcePath(stage,`design/${r.name}`));entries.push({path:`design/${r.name}`,sha256:hash(b),bytes:b.length})}
    // Explicit bounded metadata subset: no science outputs or directory-wide secrets.
    // Logs/commands can contain local paths; the OS export consent discloses this.
    const tasks=join(source,'.rimeoptics/tasks');let count=0,total=bytes.length
    try {
      await safeResourcePath(source,'.rimeoptics/tasks')
      for(const id of await readdir(tasks)) {
        if(!/^[a-f0-9-]{36}$/.test(id))continue
        for(const file of ['metadata.json','commands.json']) {
          const relative=`.rimeoptics/tasks/${id}/${file}`
          try {const path=await safeResourcePath(source,relative),st=await lstat(path);if(!st.isFile()||st.size>1024*1024)throw new Error('Run metadata exceeds package limits.');const b=await readFile(path);total+=b.length;if(++count>256||total>64*1024*1024)throw new Error('Run metadata exceeds package limits.');await write(`runs/${id}/${file}`,b)} catch(e) {if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
        }
      }
    } catch(e) {if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
    await atomicWrite(join(stage,'project.rimeoptics.json'),Buffer.from(JSON.stringify({format:'rimeoptics-directory',formatVersion:1,native:'design/project.json',metadataScope:'metadata.json and commands.json only; no results or replay certification',files:entries},null,2)))
    await validatePortable(stage)
    await rename(stage,destination)
    return join(destination,'design/project.json')
  } finally {await rm(stage,{recursive:true,force:true})}
}
export async function validatePortable(root:string) {
  const manifestPath=await safeResourcePath(root,'project.rimeoptics.json'),st=await lstat(manifestPath)
  if(!st.isFile()||st.size>1024*1024)throw new Error('Invalid portable manifest.')
  const m=JSON.parse(await readFile(manifestPath,'utf8'))
  if(m.format!=='rimeoptics-directory'||m.formatVersion!==1||m.native!=='design/project.json'||!Array.isArray(m.files)||m.files.length>385)throw new Error('Unsupported portable manifest.')
  const names=new Set<string>();let total=0
  for(const f of m.files) {
    if(typeof f.path!=='string'||(!f.path.startsWith('design/')&&!/^runs\/[a-f0-9-]{36}\/(metadata|commands)\.json$/.test(f.path))||names.has(f.path.toLowerCase())||!/^[a-f0-9]{64}$/.test(f.sha256)||!Number.isInteger(f.bytes)||f.bytes<0||f.bytes>32*1024*1024)throw new Error('Unsafe portable manifest entry.')
    names.add(f.path.toLowerCase());total+=f.bytes;if(total>128*1024*1024)throw new Error('Package exceeds 128 MiB.')
    const path=await safeResourcePath(root,f.path),st=await lstat(path)
    if(!st.isFile()||st.size!==f.bytes||hash(await readFile(path))!==f.sha256)throw new Error('Portable file hash or size mismatch.')
  }
  if(!names.has(m.native))throw new Error('Package native input missing.')
  const path=await safeResourcePath(root,m.native),bytes=await readFile(path),text=inspectBytes(bytes)
  for(const r of resourceReferences(text))if(!names.has(`design/${r.name}`.toLowerCase()))throw new Error('Resource absent from portable manifest.')
  if((await inspectResources(join(root,'design'),text)).some(r=>r.status!=='ready'))throw new Error('Portable resource validation failed.')
  await readNotices(path)
  return path
}
// Save As sidecar binds the exact input bytes as well as relative resource identities.
export async function validateSaveAsManifest(root:string,projectName:string) {
  const path=await safeResourcePath(root,`${projectName}.resources.json`),st=await lstat(path)
  if(!st.isFile()||st.size>1024*1024)throw new Error('Invalid resource manifest.')
  const m=JSON.parse(await readFile(path,'utf8')),bytes=await readFile(await safeResourcePath(root,projectName)),refs=resourceReferences(inspectBytes(bytes))
  if(m.formatVersion!==1||m.project!==projectName||m.projectSha256!==hash(bytes)||JSON.stringify(m.resources.map((r:any)=>({name:r.name,expectedSha256:r.expectedSha256})))!==JSON.stringify(refs)||(await inspectResources(root,inspectBytes(bytes))).some(r=>r.status!=='ready'))throw new Error('Save As manifest validation failed.')
}
// Save As rollback covers resources and manifest when the final native save fails.
// Pre-existing resources are never overwritten by copyResources.
export async function saveAsWithResources(source:string,destination:string,projectName:string,bytes:Buffer,save:(preparedManifest: Buffer)=>Promise<unknown>) {
  const text=inspectBytes(bytes),created:string[]=[],manifest=await safeResourcePath(destination,`${projectName}.resources.json`)
  await assertNewProjectDestination(await safeResourcePath(destination, projectName))
  for(const r of resourceReferences(text)) {const p=await safeResourcePath(destination,r.name);try{await lstat(p)}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;created.push(p)}}
  let createdManifest = false
  try {
    const entries=await copyResources(source,destination,text)
    const manifestBytes=Buffer.from(JSON.stringify({formatVersion:1,project:projectName,projectSha256:hash(bytes),resources:entries},null,2))
    await writeResourceManifest(destination,projectName,entries,bytes,manifestBytes,true)
    createdManifest = true
    return await save(manifestBytes)
  } catch(e) {
    for(const p of created.reverse())await rm(p,{force:true}).catch(()=>{})
    if (createdManifest) await rm(manifest,{force:true})
    throw e
  }
}
