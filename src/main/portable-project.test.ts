import { it, expect } from 'vitest'
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { exportPortable,validatePortable,validateSaveAsManifest } from './portable-project'
import { copyResources,importDeclaredResource,writeResourceManifest } from './project-resources'
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
it('portable directory retains exact unknown native bytes and resources, validates hashes and safe import paths',async()=>{
 const root=join(process.cwd(),'.thinkrail/context/_portable-tests',randomUUID()),src=join(root,'src'),dst=join(root,'package');await mkdir(src,{recursive:true})
 const b=Buffer.from('resource'),text=Buffer.from('\uFEFF{ "unknown":1.0000000000000000001, "pattern":{"kind":"FILE","file_name":"p.npy","sha256":"'+hash(b)+'"}}\r\n')
 await writeFile(join(src,'p.npy'),b)
 const native=await exportPortable(src,text,dst);expect(await readFile(native)).toEqual(text);expect(await validatePortable(dst)).toBe(native)
 const manifest=join(dst,'project.rimeoptics.json'),m=JSON.parse(await readFile(manifest,'utf8'));m.files[0].path='../escape';await writeFile(manifest,JSON.stringify(m));await expect(validatePortable(dst)).rejects.toThrow()
 await expect(exportPortable(src,text,dst)).rejects.toThrow('NEW')
})
it('multi-resource failure rolls back newly copied files; import only repairs declared identity',async()=>{
 const root=join(process.cwd(),'.thinkrail/context/_portable-tests',randomUUID()),src=join(root,'src'),dst=join(root,'dst');await mkdir(src,{recursive:true});await mkdir(dst)
 const a=Buffer.from('a'),b=Buffer.from('b'),text=JSON.stringify({a:{kind:'FILE',file_name:'a.npy',sha256:hash(a)},b:{kind:'FILE',file_name:'b.npy',sha256:hash(b)}})
 await writeFile(join(src,'a.npy'),a);await writeFile(join(src,'b.npy'),b);await writeFile(join(dst,'b.npy'),'collision')
 await expect(copyResources(src,dst,text)).rejects.toThrow('different bytes');expect(await readdir(dst)).toEqual(['b.npy'])
 await importDeclaredResource(dst,text,'b.npy',join(src,'b.npy'));expect(await readFile(join(dst,'b.npy'))).toEqual(b)
 await expect(importDeclaredResource(dst,text,'a.npy',join(src,'b.npy'))).rejects.toThrow('SHA-256');expect(await readdir(dst)).toEqual(['b.npy'])
 const entries=await copyResources(src,dst,text),bytes=Buffer.from(text);await writeFile(join(dst,'p.json'),bytes);await writeResourceManifest(dst,'p.json',entries,bytes);await validateSaveAsManifest(dst,'p.json')
 await writeFile(join(dst,'p.json'),text+' ');await expect(validateSaveAsManifest(dst,'p.json')).rejects.toThrow('validation')
})
it('failed final Save As removes newly copied resources and manifest',async()=>{
 const {saveAsWithResources}=await import('./portable-project')
 const root=join(process.cwd(),'.thinkrail/context/_portable-tests',randomUUID()),src=join(root,'src'),dst=join(root,'dst');await mkdir(src,{recursive:true});await mkdir(dst)
 const b=Buffer.from('p'),text=JSON.stringify({p:{kind:'FILE',file_name:'p.npy',sha256:hash(b)}});await writeFile(join(src,'p.npy'),b)
 await expect(saveAsWithResources(src,dst,'project.json',Buffer.from(text),async()=>{throw new Error('injected save failure')})).rejects.toThrow('injected')
 expect(await readdir(dst)).toEqual([])
})
