import { afterEach, expect, it, vi } from 'vitest'
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Interop } from './interop'
import { Engine } from './engine'
import { sha256 } from './resource-notices'

vi.mock('node:fs/promises', async importOriginal => ({ ...await importOriginal<typeof import('node:fs/promises')>(), link: vi.fn() }))
afterEach(()=>vi.restoreAllMocks())

it.each([false,true])('rollback preserves a replaced destination (replacement=%s)',async replacement=>{
 const real=await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
 const parent=resolve('.thinkrail/context/_interop-rollback')
 await mkdir(parent,{recursive:true})
 const root=await mkdtemp(join(parent,'case-'))
 try{
  const staged=join(root,'source.json'),destination=join(root,'copy.json'),bytes=Buffer.from('{"native":true}')
  await writeFile(staged,bytes)
  const interop=new Interop(new Engine(process.execPath,root,true,process.cwd()))
  vi.spyOn(interop,'get').mockReturnValue({directory:root,project:staged,preview:{token:'fixture',kind:'lens',native:bytes.toString(),sha256:sha256(bytes),details:null,notices:null},notices:Buffer.from('{}')})
  vi.mocked(link).mockImplementation(async(from,to)=>{
   if(String(to).endsWith('.notices.json')){
    if(replacement){await real.unlink(destination);await real.writeFile(destination,'other process bytes',{flag:'wx'})}
    throw new Error('injected notices publication failure')
   }
   await real.link(from,to)
  })
  await expect(interop.saveNative('fixture',destination)).rejects.toThrow('injected notices publication failure')
  if(replacement)expect(await readFile(destination,'utf8')).toBe('other process bytes')
  else await expect(readFile(destination)).rejects.toMatchObject({code:'ENOENT'})
  await expect(readFile(`${destination}.notices.json`)).rejects.toMatchObject({code:'ENOENT'})
 }finally{await rm(root,{recursive:true,force:true})}
})
