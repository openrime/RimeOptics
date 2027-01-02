import { mkdtemp, mkdir, symlink, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskRegistry } from './task-registry'

async function project(){return mkdtemp(join(tmpdir(),'rime-registry-'))}
describe('TaskRegistry',()=>{
 it('enforces transitions and immutable identity, and returns isolated clones',async()=>{const root=await project(),r=new TaskRegistry(root),task=await r.create('run',undefined,'hash',['tool','secret']);const copy=r.get(task.id);copy.argv.push('mutated');expect(r.get(task.id).argv).toEqual(['tool','secret']);await expect(r.transition(task.id,'succeeded')).rejects.toThrow();await expect(r.transition(task.id,'validating',{id:'different'})).rejects.toThrow('immutable');await r.transition(task.id,'validating');await r.transition(task.id,'running');await r.transition(task.id,'succeeded');await expect(r.transition(task.id,'failed')).rejects.toThrow()})
 it('reloads active records as interrupted and skips malformed/link records with warnings',async()=>{const root=await project(),r=new TaskRegistry(root),task=await r.create('run');const bad='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';await mkdir(join(root,'.rimeoptics','tasks',bad),{recursive:true});await writeFile(join(root,'.rimeoptics','tasks',bad,'task.json'),'{broken');const external=await project();await symlink(external,join(root,'.rimeoptics','tasks','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),'junction');const reloaded=new TaskRegistry(root);await reloaded.reload();expect(reloaded.get(task.id).status).toBe('interrupted');expect(reloaded.reloadWarnings.length).toBeGreaterThan(0);expect(JSON.parse(await readFile(join(root,'.rimeoptics','tasks',task.id,'task.json'),'utf8')).status).toBe('interrupted')})
 it('exports allowlisted diagnostics without command args, logs, or private paths/secrets',async()=>{const root=await project(),r=new TaskRegistry(root),task=await r.create('run');await r.transition(task.id,'validating');await r.transition(task.id,'running');await r.transition(task.id,'succeeded',{argv:['python','--token=TOPSECRET','C:\\Users\\Alice Smith\\private'],logs:['Bearer VERYSECRET','/home/alice/private.txt'],cwd:'\\\\server\\share\\user',executable:'C:\\private\\tool.exe',artifacts:['/private/result'],reportPath:'../secret'}).catch(()=>{});const current=r.get(task.id);expect(current.status).toBe('running');await r.transition(task.id,'succeeded',{argv:['python','--token=TOPSECRET'],logs:['Bearer VERYSECRET'],cwd:'C:\\private\\work',executable:'C:\\private\\tool.exe',artifacts:['/private/result']});const exported=JSON.stringify(r.exportRecord(task.id));for(const token of ['TOPSECRET','VERYSECRET','Alice Smith','private','/private'])expect(exported).not.toContain(token);expect(exported).toContain('[omitted for privacy]')})
 it('silently skips artifact-only UUID directories without task.json and bounds large command outputs within 256 KiB so records reload cleanly',async()=>{
  const root=await project(),r=new TaskRegistry(root)
  const artifactOnly='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  await mkdir(join(root,'.rimeoptics','tasks',artifactOnly),{recursive:true})
  await writeFile(join(root,'.rimeoptics','tasks',artifactOnly,'analysis.json'),'{"ok":true}')

  const task=await r.create('analyze')
  await r.transition(task.id,'validating')
  await r.transition(task.id,'running')
  const hugeStdout='X'.repeat(500_000)
  const hugeStderr='Y'.repeat(500_000)
  await r.transition(task.id,'succeeded',{
   logs:[hugeStdout,hugeStderr],
   commands:Array.from({length:12},(_,i)=>({argv:['python','-m','os_optics',`step-${i}`],exitCode:0,stdout:hugeStdout,stderr:hugeStderr,truncated:false})),
  })

  const rawBytes=await readFile(join(root,'.rimeoptics','tasks',task.id,'task.json'))
  expect(rawBytes.length).toBeLessThanOrEqual(256*1024)

  const reloaded=new TaskRegistry(root)
  await reloaded.reload()
  expect(reloaded.reloadWarnings).toEqual([])
  const loaded=reloaded.get(task.id)
  expect(loaded.status).toBe('succeeded')
  expect(loaded.commands?.[0]?.truncated).toBe(true)
 })
})
