import { readFile, lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { atomicWrite } from './project-store'
export const sha256=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
// Immutable origin evidence: originProjectSha256 is NOT a claim about later edits.
export function noticeBytes(originProject:Buffer,evidence:unknown):Buffer {
 const payload={format:'rimeoptics-origin',version:1,originProjectSha256:sha256(originProject),evidence}
 const bytes=Buffer.from(JSON.stringify(payload))
 return Buffer.from(JSON.stringify({sha256:sha256(bytes),payload},null,2))
}
export async function readNotices(project:string):Promise<Buffer|undefined> {
 const path=`${project}.notices.json`
 try {
  const st=await lstat(path)
  if(!st.isFile()||st.isSymbolicLink()||st.size>4*1024*1024)throw new Error('Invalid origin notices sidecar.')
  const b=await readFile(path),v=JSON.parse(b.toString('utf8'))
  if(v.payload?.format!=='rimeoptics-origin'||v.payload.version!==1||! /^[a-f0-9]{64}$/.test(v.payload.originProjectSha256)||v.sha256!==sha256(Buffer.from(JSON.stringify(v.payload))))throw new Error('Origin notices hash mismatch.')
  return b
 }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e}
}
export async function copyNotices(source:string,destination:string) {
 const b=await readNotices(source)
 if(b)await atomicWrite(`${destination}.notices.json`,b)
}
