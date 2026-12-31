import { it,expect } from 'vitest'
import { mkdir,writeFile,readFile,symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID,createHash } from 'node:crypto'
import { copyResources,inspectResources,safeResourcePath,writeResourceManifest } from './project-resources'
it('copies only exact referenced hash-verified FILE resources, rejects traversal and collisions',async()=>{
  const root=join(process.cwd(),'.thinkrail/context/_resource-tests',randomUUID()), src=join(root,'source'),dst=join(root,'destination')
  await mkdir(src,{recursive:true});await mkdir(dst,{recursive:true})
  const bytes=Buffer.from('pattern bytes'),sha256=createHash('sha256').update(bytes).digest('hex'),text=JSON.stringify({pattern:{kind:'FILE',file_name:'pattern.npy',sha256}})
  expect((await inspectResources(src,text))[0].status).toBe('missing')
  await writeFile(join(src,'pattern.npy'),bytes)
  expect((await inspectResources(src,text))[0].status).toBe('ready')
  const entries=await copyResources(src,dst,text);await writeResourceManifest(dst,'project.json',entries)
  expect(await readFile(join(dst,'pattern.npy'))).toEqual(bytes)
  await writeFile(join(dst,'pattern.npy'),'collision');await expect(copyResources(src,dst,text)).rejects.toThrow('different bytes')
  for(const name of ['../escape','C:/escape','/escape','a\\b','a/../b','a//b']) await expect(safeResourcePath(src,name)).rejects.toThrow('Unsafe')
  await writeFile(join(src,'pattern.npy'),'corrupt'); expect((await inspectResources(src,text))[0].status).toBe('hash-mismatch')
})
it('rejects a linked resource ancestor without scanning it',async()=>{
  const root=join(process.cwd(),'.thinkrail/context/_resource-tests',randomUUID());await mkdir(root,{recursive:true})
  await mkdir(join(root,'real')); await symlink(join(root,'real'),join(root,'link'),'junction')
  await expect(safeResourcePath(root,'link/array.npy')).rejects.toThrow('link')
})
