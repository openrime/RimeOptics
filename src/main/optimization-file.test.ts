import { afterEach, expect, it, vi } from 'vitest'
import { constants } from 'node:fs'
import { mkdir, open, readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Optimization } from './optimization'
import { assertSafeTaskWrite, createTaskDirectory } from './task-path'

vi.mock('node:fs/promises', async importOriginal => {
 const actual=await importOriginal<typeof import('node:fs/promises')>()
 return {...actual,open:vi.fn(actual.open),readFile:vi.fn(actual.readFile)}
})
vi.mock('./task-path', async importOriginal => {
 const actual=await importOriginal<typeof import('./task-path')>()
 return {...actual,assertSafeTaskWrite:vi.fn(actual.assertSafeTaskWrite)}
})
afterEach(()=>{vi.restoreAllMocks(); vi.clearAllMocks()})
async function fixture(){
 const root=resolve('.thinkrail/context/_optimization-file',crypto.randomUUID())
 await mkdir(root,{recursive:true})
 const directory=await createTaskDirectory(root,'11111111-1111-4111-8111-111111111111')
 const path=join(directory,'best-project.json'); await writeFile(path,'{}')
 const service=new Optimization({store:{path:join(root,'project.json')}} as any)
 return {root,directory,path,read:()=> (service as any).fileBytes(directory,'best-project.json') as Promise<Buffer>}
}
it('rc_1d8a4419: rejects a swap-restore at open by comparing the handle identity before reading',async()=>{
 const f=await fixture(),foreign=join(f.root,'foreign.json'); await writeFile(foreign,'secret')
 const actual=await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
 const handle=await actual.open(foreign,'r'),read=vi.spyOn(handle,'read'),close=vi.spyOn(handle,'close')
 // Models opening a substituted entry (including a followed link on Windows),
 // then restoring the original path before any post-read lstat can observe it.
 vi.mocked(open).mockResolvedValueOnce(handle)
 await expect(f.read()).rejects.toThrow('changed while it was being opened')
 expect(read).not.toHaveBeenCalled(); expect(readFile).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce()
})
it('rc_1d8a4419: no-follow rejects a real symlink substituted immediately before open',async()=>{
 const f=await fixture(),foreign=join(f.root,'foreign.json'),saved=join(f.directory,'saved.json')
 await writeFile(foreign,'secret')
 const probe=join(f.directory,'probe.json')
 try { await symlink(foreign,probe) }
 catch(error){ if(['EPERM','EACCES'].includes((error as NodeJS.ErrnoException).code!))return; throw error }
 finally { await unlink(probe).catch(()=>{}) }
 const actual=await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
 vi.mocked(open).mockImplementationOnce(async(path,flags)=>{
  await rename(f.path,saved); await symlink(foreign,f.path)
  try { return await actual.open(path,flags) }
  finally { await unlink(f.path); await rename(saved,f.path) }
 })
 await expect(f.read()).rejects.toThrow()
 expect(readFile).not.toHaveBeenCalled()
})
it('uses bounded handle reads, handles partial reads and closes the handle',async()=>{
 const f=await fixture(),actual=await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
 const handle=await actual.open(f.path,'r'),original=handle.read.bind(handle)
 const read=vi.spyOn(handle,'read').mockImplementation(((buffer:Buffer,offset:number,length:number,position:number)=>original(buffer,offset,Math.min(length,1),position)) as typeof handle.read)
 const close=vi.spyOn(handle,'close'); vi.mocked(open).mockResolvedValueOnce(handle)
 expect((await f.read()).toString()).toBe('{}')
 expect(read).toHaveBeenCalledTimes(3); expect(close).toHaveBeenCalledOnce(); expect(readFile).not.toHaveBeenCalled()
 expect(vi.mocked(open).mock.calls.at(-1)?.[1]).toBe(constants.O_RDONLY|(constants.O_NOFOLLOW??0))
})
it('rejects growth during the read without consuming unbounded bytes',async()=>{
 const f=await fixture(),actual=await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
 const handle=await actual.open(f.path,'r'),original=handle.read.bind(handle)
 const read=vi.spyOn(handle,'read').mockImplementationOnce((async(buffer:Buffer,offset:number,length:number,position:number)=>{
  await writeFile(f.path,'x'.repeat(10000))
  return original(buffer,offset,length,position)
 }) as typeof handle.read)
 const close=vi.spyOn(handle,'close'); vi.mocked(open).mockResolvedValueOnce(handle)
 await expect(f.read()).rejects.toThrow('changed while it was being read')
 expect((read.mock.calls[0] as unknown as [Buffer,number,number,number])[2]).toBe(3); expect(close).toHaveBeenCalledOnce()
})
it('rechecks parent containment after reading',async()=>{
 const f=await fixture(),actual=await vi.importActual<typeof import('./task-path')>('./task-path')
 vi.mocked(assertSafeTaskWrite).mockImplementationOnce(actual.assertSafeTaskWrite).mockRejectedValueOnce(new Error('Unsafe task path: parent replaced'))
 await expect(f.read()).rejects.toThrow('parent replaced')
 expect(assertSafeTaskWrite).toHaveBeenCalledTimes(2)
})
it('rejects an oversized artifact before opening it',async()=>{
 const f=await fixture(); await writeFile(f.path,Buffer.alloc(8*1024*1024+1))
 await expect(f.read()).rejects.toThrow('exceeds limits')
 expect(open).not.toHaveBeenCalled()
})
