import { mkdir, mkdtemp, readFile, writeFile, readdir, lstat, rename, rm, link } from 'node:fs/promises'
import { join, dirname, extname, basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Engine, execute, runtimeEnvironment } from './engine'
import { inspectBytes } from './project-store'
import { resourceReferences, safeResourcePath } from './project-resources'
import { noticeBytes, readNotices, sha256 } from './resource-notices'
import { validateInterop, type LensSearchRequest, type ResourcePreview } from '../shared/interop'

interface Staged {directory:string;project:string;preview:ResourcePreview;notices:Buffer}

function formatUpstreamError(value: any): string {
 const err = value?.error
 if (!err || typeof err !== 'object') return `Upstream refused: ${JSON.stringify(value).slice(0, 4000)}`
 const parts: string[] = []
 const code = typeof err.code === 'string' ? err.code : 'ERROR'
 const msg = typeof err.message === 'string' ? err.message : JSON.stringify(err).slice(0, 1200)
 parts.push(`Upstream refused (${code}): ${msg}`)
 const didYouMean = Array.isArray(err.details?.did_you_mean) && err.details.did_you_mean.length ? err.details.did_you_mean.slice(0, 6).join(', ') : ''
 if (didYouMean) parts.push(`Did you mean: ${didYouMean}?`)
 const supported = Array.isArray(err.details?.supported) && err.details.supported.length ? err.details.supported.slice(0, 13).join(', ') : ''
 if (supported) parts.push(`Supported: ${supported}.`)
 if (typeof err.hint === 'string' && err.hint) parts.push(`Hint: ${err.hint}`)
 return parts.join(' ')
}

const PACKAGE_META_SCRIPT = `
import importlib, importlib.metadata as m, json, pathlib, sys
dist_name, mod_name = sys.argv[1], sys.argv[2]
mod = importlib.import_module(mod_name)
dist = m.distribution(dist_name)
lic = ""
for f in (dist.files or []):
    s = str(f).replace("\\\\", "/")
    if s.endswith("/LICENSE") or s == "LICENSE" or "licenses/LICENSE" in s:
        try:
            text = pathlib.Path(dist.locate_file(f)).read_text(encoding="utf-8")
            if text:
                lic = text
                break
        except Exception:
            pass
print(json.dumps({"path": str(pathlib.Path(mod.__file__).parent), "version": dist.version, "license": lic}))
`

const LENS_SEARCH_SCRIPT = `
import contextlib, io, json, pathlib, re, sqlite3, sys
import os_optics_lens, os_optics_lens.cli as cli

SYNONYMS = {
    "佳能": ["canon"],
    "尼康": ["nikon", "nikkor"],
    "索尼": ["sony"],
    "适马": ["sigma"],
    "蔡司": ["zeiss"],
    "富士": ["fujifilm", "fuji"],
    "腾龙": ["tamron"],
    "大立光": ["largan"],
    "奥林巴斯": ["olympus", "zuiko"],
    "鱼眼": ["fisheye"],
    "人像": ["portrait"],
    "微距": ["macro", "micro"],
    "超广角": ["ultrawide", "ultra wide", "ultra-wide"],
    "广角": ["wide"],
    "长焦": ["tele"],
    "远摄": ["tele"],
    "变焦": ["zoom"],
    "定焦": ["fixed_focal_length", "prime"],
    "饼干": ["pancake"],
    "全画幅": ["full-frame", "full_frame"],
    "半画幅": ["aps-c", "aps_c"],
    "一英寸": ["one_inch", "1-inch"],
    "显微": ["microscope", "microscopy"],
    "内窥": ["endoscop"],
    "望远": ["telescop", "astronomy"],
    "目镜": ["eyepiece"],
    "投影": ["projection"],
    "机器视觉": ["machine_vision", "machine vision"],
    "手机": ["phone", "mobile_imaging", "largan"],
    "非球面": ["aspher"],
    "球面": ["spherical"],
    "双高斯": ["gauss"],
    "胶合": ["cemented", "achromat"],
    "消色差": ["achromat"],
    "红外": ["infrared", "nir", "mwir", "lwir"],
    "可见光": ["visible"],
    "宇瞳": ["wo2020213337", "18 mm f/2"],
}

FIELD_ALIASES = {
    "efl": "first_order.effective_focal_length_mm",
    "focal_length": "first_order.effective_focal_length_mm",
    "focal_length_mm": "first_order.effective_focal_length_mm",
    "f_number": "aperture.entrance_pupil_f_number",
    "fno": "aperture.entrance_pupil_f_number",
    "f/#": "aperture.entrance_pupil_f_number",
    "stop_diameter": "aperture.stop_opening_diameter_mm",
    "ttl": "first_order.total_track_mm",
    "total_track": "first_order.total_track_mm",
    "bfl": "first_order.back_focal_length_mm",
    "back_focal_length": "first_order.back_focal_length_mm",
    "hfov": "field.half_field_deg",
    "half_field": "field.half_field_deg",
    "image_circle": "image_format.image_circle_diameter_mm",
    "wavelength": "spectrum.primary_wavelength_nm",
    "elements": "design.powered_element_count",
}

OP_ALIASES = {
    "<=": "lte",
    ">=": "gte",
    "<": "lt",
    ">": "gt",
    "==": "eq",
    "=": "eq",
    "!=": "ne",
    "between": "between_inclusive",
}

def normalize_where(clause: str) -> str:
    s = clause.strip()
    m = re.match(r"^([A-Za-z0-9_.#/-]+)\\s*(<=|>=|!=|==|=|<|>)\\s*(.+)$", s)
    if m:
        fact, op, val = m.group(1), m.group(2), m.group(3).strip()
        fact = FIELD_ALIASES.get(fact.lower(), fact)
        op = OP_ALIASES.get(op, op)
        return f"{fact} {op} {val}"
    parts = s.split(None, 2)
    if len(parts) == 3:
        fact = FIELD_ALIASES.get(parts[0].lower(), parts[0])
        op = OP_ALIASES.get(parts[1].lower(), parts[1])
        return f"{fact} {op} {parts[2]}"
    return s

def expand_token(tok: str) -> list[str]:
    low = tok.lower()
    if low in SYNONYMS:
        return [low, *SYNONYMS[low]]
    variants = [low]
    for zh, en_list in SYNONYMS.items():
        if zh in low:
            variants.extend(en_list)
    mm = re.match(r"^(\\d+(?:\\.\\d+)?)\\s*mm$", low)
    if mm:
        num = mm.group(1)
        variants.extend([f"{num} mm", f"{num}mm", f" {num}."])
    fn = re.match(r"^f/?(\\d+(?:\\.\\d+)?)$", low)
    if fn:
        variants.append(f"f/{fn.group(1)}")
    return list(dict.fromkeys(variants))

req_dir = pathlib.Path(sys.argv[1])
payload = json.loads((req_dir / "input.json").read_text(encoding="utf-8"))
pkg = pathlib.Path(os_optics_lens.__file__).parent
db_path = pkg / "_data" / "index.sqlite"
attr_path = pkg / "_data" / "corpus" / "licenses" / "attributions.json"
attributions = json.loads(attr_path.read_text(encoding="utf-8")) if attr_path.exists() else {}

con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
source_map = {}
haystacks = {}
facet_map = {}
for rpk, val in con.execute("SELECT record_pk, value FROM facets").fetchall():
    facet_map.setdefault(rpk, []).append(str(val))

total_records = 0
for rpk, rid, title, fam, sjson in con.execute(
    "SELECT r.record_pk, r.record_id, r.title, r.family_id, coalesce(s.source_json, '{}') "
    "FROM records r LEFT JOIN original_sources s ON r.record_pk = s.record_pk"
).fetchall():
    total_records += 1
    try:
        src = json.loads(sjson)
    except Exception:
        src = {}
    attr_text = attributions.get(rid, {}).get("attribution", "") if isinstance(attributions.get(rid), dict) else ""
    assignee = src.get("assignee") or ""
    ref = src.get("reference") or ""
    if not assignee and "flaresim_nuke" in attr_text:
        for brand in ["Canon", "Nikon", "Sony", "Sigma", "Zeiss", "Fujifilm", "Tamron", "Olympus"]:
            if brand.lower() in attr_text.lower() or brand.lower() in title.lower():
                assignee = f"{brand} (FlareSim)"
                break
        if not assignee:
            assignee = "FlareSim corpus"
    elif not assignee and "OpenSci" in attr_text:
        assignee = "OpenSci"
    elif not assignee and "optiland" in attr_text.lower():
        assignee = "Optiland"
    elif not assignee and "LensLibrary" in attr_text:
        assignee = "LensLibrary"
    summary_parts = [p for p in [assignee, ref] if p]
    source_map[rid] = " · ".join(summary_parts) if summary_parts else (src.get("type") or "")
    hay = " ".join([
        rid, title or "", fam or "", assignee, ref,
        str(src.get("title") or ""), str(src.get("locator") or ""),
        attr_text, " ".join(facet_map.get(rpk, []))
    ]).lower()
    haystacks[rid] = hay

snapshot_id = dict(con.execute("SELECT key, value FROM meta").fetchall()).get("snapshot_id", "")
con.close()

query_text = (payload.get("query") or "").strip()
matched_ids = None
if query_text:
    raw_tokens = [t for t in query_text.split() if t][:8]
    expanded = [expand_token(t) for t in raw_tokens]
    matched_ids = [
        rid for rid, hay in haystacks.items()
        if all(any(v in hay for v in group) for group in expanded)
    ]
    if not matched_ids:
        empty = {
            "ok": True,
            "snapshot": {"id": snapshot_id, "records": total_records},
            "result": {
                "mode": "starting_point",
                "total": {
                    "evaluated": 0, "MATCH": 0, "UNCONFIRMED": 0, "DOES_NOT_MATCH": 0,
                    "excluded": {"filters": total_records, "missing_fact": 0, "out_of_range": 0, "hard_shortfall": 0, "outcome": 0},
                    "listed": 0,
                },
                "candidates": [],
                "page": {"limit": 20, "offset": 0, "returned": 0, "next_cursor": None},
            },
            "bounds": {"max_output_bytes": 262144, "output_bytes": 0, "truncated": False},
        }
        print(json.dumps(empty))
        sys.exit(0)

filters_list = payload.get("filters") or []
where_list = [normalize_where(w) for w in (payload.get("where") or [])]
ranges_list = payload.get("ranges") or []
target_efl = payload.get("targetEfl")
sort_order = payload.get("sort") or "relevance"
include_unconfirmed = bool(payload.get("includeUnconfirmed", False))
cursor = payload.get("cursor") or None

range_flags = []
for r in ranges_list:
    lo = "" if r.get("min") is None else str(r["min"])
    hi = "" if r.get("max") is None else str(r["max"])
    range_flags.append(f"{r['fact']}={lo}:{hi}")

mode = "starting_point" if (targets_flag_needed := (isinstance(target_efl, dict) and target_efl.get("value") is not None) or not where_list) else "specification"
explain_argv = ["search", "--explain-request", "--mode", mode]
for f in filters_list:
    explain_argv.extend(["--filter", f])
for rf in range_flags:
    explain_argv.extend(["--range", rf])
for w in where_list:
    explain_argv.extend(["--where", w])
if isinstance(target_efl, dict) and target_efl.get("value") is not None:
    t_str = f"first_order.effective_focal_length_mm={target_efl['value']}"
    if target_efl.get("tolerance") is not None:
        t_str += f"~{target_efl['tolerance']}"
    explain_argv.extend(["--target", t_str])

sort_map = {
    "efl_asc": "first_order.effective_focal_length_mm:asc",
    "efl_desc": "first_order.effective_focal_length_mm:desc",
    "fnum_asc": "aperture.entrance_pupil_f_number:asc",
    "ttl_asc": "first_order.total_track_mm:asc",
}
if sort_order in sort_map:
    explain_argv.extend(["--prefer", sort_map[sort_order]])

exp_out = io.StringIO()
exp_err = io.StringIO()
exp_code = 0
with contextlib.redirect_stdout(exp_out), contextlib.redirect_stderr(exp_err):
    try:
        exp_code = cli.main(explain_argv)
    except SystemExit as e:
        exp_code = int(e.code) if isinstance(e.code, int) else 1

if exp_code != 0:
    if exp_out.getvalue().strip():
        print(exp_out.getvalue().strip())
    if exp_err.getvalue():
        sys.stderr.write(exp_err.getvalue())
    sys.exit(exp_code)

explained = json.loads(exp_out.getvalue())
req_doc = explained["result"]["normalized"]
if mode != "starting_point":
    req_doc.pop("hard_shortfall", None)
    req_doc.pop("targets", None)
elif not req_doc.get("targets"):
    req_doc.pop("targets", None)
if not req_doc.get("preferences"):
    req_doc.pop("preferences", None)
if matched_ids is not None:
    req_doc.setdefault("filters", {})["record_ids"] = matched_ids
req_doc["include"] = ["MATCH", "UNCONFIRMED"] if include_unconfirmed else ["MATCH"]
req_doc["fields"] = [
    "first_order.effective_focal_length_mm",
    "aperture.entrance_pupil_f_number",
    "aperture.stop_opening_diameter_mm",
    "first_order.total_track_mm",
    "first_order.back_focal_length_mm",
    "spectrum.primary_wavelength_nm",
]
req_doc["detail"] = "full" if where_list else "compact"
req_doc["limit"] = 20
req_doc["cursor"] = cursor
req_doc["max_output_bytes"] = 262144

req_file = req_dir / "request.json"
req_file.write_text(json.dumps(req_doc), encoding="utf-8")
out_buf = io.StringIO()
err_buf = io.StringIO()
code = 0
with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
    try:
        code = cli.main(["search", "--request", str(req_file)])
    except SystemExit as e:
        code = int(e.code) if isinstance(e.code, int) else 1

raw_out = out_buf.getvalue().strip()
if code == 0 and raw_out:
    try:
        parsed = json.loads(raw_out)
        if parsed.get("ok") and isinstance(parsed.get("result", {}).get("candidates"), list):
            for c in parsed["result"]["candidates"]:
                rid = c.get("record_id")
                if rid and rid in source_map and source_map[rid]:
                    c["source_summary"] = source_map[rid]
            raw_out = json.dumps(parsed)
    except Exception:
        pass
if raw_out:
    print(raw_out)
if err_buf.getvalue():
    sys.stderr.write(err_buf.getvalue())
sys.exit(code)
`

export class Interop {
 private previews=new Map<string,Staged>()
 constructor(readonly engine:Engine){}
 private async stage(){const root=join(this.engine.root,'interop');await mkdir(root,{recursive:true});return mkdtemp(join(root,'preview-'))}
 async command(module:'os_optics_lens'|'os_optics_kit',args:string[],cwd=this.engine.root,allowRefused=false,signal?:AbortSignal){
  const r=await execute(this.engine.python,['-I','-m',module,...args],cwd,runtimeEnvironment(this.engine.root),undefined,signal)
  if(r.cancelled)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
  if(r.truncated)throw new Error('Upstream output exceeded its bound; not accepted.')
  let value:any;try{value=JSON.parse(r.stdout)}catch{throw new Error(`Upstream returned no JSON audit: ${r.stderr.slice(0,1500)}`)}
  if((r.exitCode!==0&&!allowRefused)||value.ok===false)throw new Error(formatUpstreamError(value))
  return value
 }
 async discover(signal?:AbortSignal){return {info:await this.command('os_optics_lens',['info'],this.engine.root,false,signal),facets:await this.command('os_optics_lens',['facets'],this.engine.root,false,signal),fields:await this.command('os_optics_lens',['fields','--limit','100'],this.engine.root,false,signal),cases:await this.command('os_optics_kit',['cases','list'],this.engine.root,false,signal)}}
 async compareLenses(refs:string[],fields?:string[],signal?:AbortSignal){
  validateInterop({kind:'compareLenses',refs,...(fields?{fields}:{})})
  const args=['compare',...refs,...(fields&&fields.length?['--fields',fields.join(',')]:[]),'--max-output-bytes','262144']
  return this.command('os_optics_lens',args,this.engine.root,false,signal)
 }
 async interopCatalog(entryId?:string,signal?:AbortSignal){
  validateInterop({kind:'interopCatalog',...(entryId?{entryId}:{})})
  const args=entryId?['interop','show',entryId,'--json']:['interop','list','--json']
  const r=await this.engine.command(args,this.engine.root,undefined,signal)
  if(r.cancelled)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
  if(r.truncated)throw new Error('Upstream interop catalog output exceeded bounds.')
  if(r.exitCode!==0)throw new Error((r.stderr.trim()||r.stdout.trim()||'os-optics interop query failed.').slice(0,1500))
  return JSON.parse(r.stdout)
 }
 async modulatorCatalog(profileName?:string,wavelengthNm?:number,signal?:AbortSignal){
  validateInterop({kind:'modulatorCatalog',...(profileName?{profileName}:{}),...(wavelengthNm!==undefined?{wavelengthNm}:{})})
  const args=profileName
   ?['-X','utf8','-I','-m','os_optics_kit','modulator','profile',profileName]
   :['-X','utf8','-I','-m','os_optics_kit','modulator','profiles',...(wavelengthNm!==undefined?['--wavelength-nm',String(wavelengthNm)]:[])]
  const r=await execute(this.engine.python,args,this.engine.root,runtimeEnvironment(this.engine.root),undefined,signal)
  if(r.cancelled)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
  if(r.truncated)throw new Error('Upstream modulator profile output exceeded bounds.')
  let parsed:any
  try{parsed=JSON.parse(r.stdout)}catch{throw new Error((r.stderr.trim()||'os-optics-kit modulator returned no JSON.').slice(0,1500))}
  if(r.exitCode!==0||parsed?.ok===false)throw new Error(formatUpstreamError(parsed))
  return parsed
 }
 async search(input:unknown,signal?:AbortSignal){
  const v=validateInterop(input)
  if(v.kind!=='search')throw new Error('Expected search.')
  const stageDir=await this.stage()
  try{
   await writeFile(join(stageDir,'input.json'),JSON.stringify(v as LensSearchRequest),'utf8')
   const r=await execute(this.engine.python,['-I','-c',LENS_SEARCH_SCRIPT,stageDir],this.engine.root,runtimeEnvironment(this.engine.root),undefined,signal)
   if(r.cancelled)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
   if(r.truncated)throw new Error('Upstream output exceeded its bound; not accepted.')
   let value:any;try{value=JSON.parse(r.stdout)}catch{throw new Error(`Upstream returned no JSON audit: ${r.stderr.slice(0,1500)}`)}
   if(r.exitCode!==0||value.ok===false)throw new Error(formatUpstreamError(value))
   return value
  }finally{await rm(stageDir,{recursive:true,force:true}).catch(()=>{})}
 }
 private async packageMetadata(distName:string,moduleName:string,signal?:AbortSignal):Promise<{path:string;version:string;license:string}>{
  const r=await execute(this.engine.python,['-I','-c',PACKAGE_META_SCRIPT,distName,moduleName],this.engine.root,runtimeEnvironment(this.engine.root),undefined,signal)
  if(r.cancelled)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
  if(r.exitCode!==0||r.truncated)throw new Error('Installed resource package unavailable.')
  const parsed=JSON.parse(r.stdout) as {path:string;version:string;license:string}
  if(!parsed.path||!parsed.version)throw new Error('Installed resource package metadata incomplete.')
  return parsed
 }
 private async remember(directory:string,project:string,kind:ResourcePreview['kind'],details:unknown,notices:unknown){
  const bytes=await readFile(project),native=inspectBytes(bytes)
  const token=randomUUID(),preview={token,kind,native,sha256:sha256(bytes),details,notices}
  this.previews.set(token,{directory,project,preview,notices:noticeBytes(bytes,notices)})
  // Tokens are session-local and bounded; no renderer-supplied filesystem paths.
  if(this.previews.size>12){const key=this.previews.keys().next().value!;this.previews.delete(key)}
  return preview
 }
 async lens(id:string,configuration:string|null,signal?:AbortSignal){
  validateInterop({kind:'inspect',id,configuration})
  const details=await this.command('os_optics_lens',['inspect',id,...(configuration?['--configuration',configuration]:[]),'--fields','first_order,aperture,performance,spectrum','--evidence','all','--prescription','full','--max-output-bytes','262144'],this.engine.root,false,signal)
  const directory=await this.stage(),project=join(directory,'project.json')
  await this.command('os_optics_lens',['project',id,'--revision',String(details.result.revision),'--out',project],this.engine.root,false,signal)
  if(sha256(await readFile(project))!==details.result.native_project.sha256)throw new Error('Lens native handoff hash mismatch.')
  const lensPkg=await this.packageMetadata('os-optics-lens','os_optics_lens',signal)
  const corpus=join(lensPkg.path,'_data/corpus')
  const attributions=JSON.parse(await readFile(join(corpus,'licenses/attributions.json'),'utf8')),attribution=attributions[id]
  if(!attribution||!Array.isArray(attribution.notice_paths))throw new Error('Record attribution unavailable; copy refused.')
  const notices=[]
  for(const path of attribution.notice_paths){const file=await safeResourcePath(corpus,path);notices.push({path,text:await readFile(file,'utf8')})}
  const record=JSON.parse(await readFile(await safeResourcePath(corpus,`records/${id.slice(5,7)}/${id}/record.json`),'utf8'))
  return this.remember(directory,project,'lens',details,{package:'os-optics-lens',version:lensPkg.version,snapshot:details.snapshot,record,attribution,notices})
 }
 async case(id:string,signal?:AbortSignal){
  validateInterop({kind:'case',id})
  const index=await this.command('os_optics_kit',['cases','list'],this.engine.root,false,signal),entry=index.cases.find((c:any)=>c.name===id)
  if(!entry)throw new Error('Unknown installed case.')
  const directory=await this.stage()
  await this.command('os_optics_kit',['cases','copy',id,'--dest',directory],this.engine.root,false,signal)
  const project=join(directory,id,'project.json')
  if(sha256(await readFile(project))!==entry.project_sha256)throw new Error('Case native hash mismatch.')
  // show is Markdown, not JSON. It is displayed, never executed.
  const shown=await execute(this.engine.python,['-I','-m','os_optics_kit','cases','show',id],this.engine.root,runtimeEnvironment(this.engine.root),undefined,signal)
  if(shown.cancelled)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
  if(shown.exitCode!==0||shown.truncated)throw new Error('Case provenance unavailable.')
  const caseRoot=dirname(project),files:Record<string,string>={}
  for(const name of entry.files.filter((p:string)=>/\.(md|json|csv|txt)$/i.test(p))){const path=await safeResourcePath(caseRoot,name),s=await lstat(path);if(s.size>1024*1024)throw new Error('Case evidence too large.');files[name]=await readFile(path,'utf8')}
  const kitPkg=await this.packageMetadata('os-optics-kit','os_optics_kit',signal)
  if(!kitPkg.license)throw new Error('Installed Kit license metadata unavailable.')
  return this.remember(directory,project,'case',{entry,description:shown.stdout,parameters:JSON.parse(await readFile(project,'utf8'))},{package:'os-optics-kit',version:kitPkg.version,entry,license:kitPkg.license,files,warning:'Scripts are not executed or published. Missing FILE resources require separate explicit import.'})
 }
 async compileCsvPrescriptionToDirectory(csvBytes:Buffer,sourceLabel:string,directory:string,signal?:AbortSignal):Promise<{projectPath:string;audit:any}>{
  const input=join(directory,'source.csv')
  const project=join(directory,'project.json')
  await writeFile(input,csvBytes,{flag:'wx'})
  const fragRes=await this.engine.command(['project','import-prescription',input,'--format','csv-surface-table/1','--glass-source','catalog','--model-id','imported_lens'],directory,undefined,signal)
  if(fragRes.cancelled)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
  if(fragRes.truncated)throw new Error('CSV prescription import output exceeded bounds.')
  let frag:any=null
  try{frag=JSON.parse(fragRes.stdout)}catch{throw new Error((fragRes.stderr.trim()||fragRes.stdout.trim()||'CSV prescription import failed.').slice(0,1800))}
  if(fragRes.exitCode!==0||frag?.ok===false)throw new Error(formatUpstreamError(frag))

  // Estimate axial track & aperture from imported compound envelope + CSV trailing thickness
  const topModel=(Array.isArray(frag.optical_models)?frag.optical_models:[]).find((m:any)=>m?.model_id==='imported_lens')
  const envZMax=Number(topModel?.model?.envelope?.z_max_mm)
  const envDiam=Number(topModel?.model?.envelope?.diameter_mm)
  let csvTrackSum=0
  const csvLines=csvBytes.toString('utf8').split(/\r?\n/).filter(l=>l.trim()&&!l.trim().startsWith('#'))
  if(csvLines.length>=2){
   const hdr=csvLines[0]!.split(',').map(s=>s.trim().toLowerCase())
   const tIdx=hdr.indexOf('thickness')
   if(tIdx>=0){
    for(const row of csvLines.slice(1)){
     const v=Number(row.split(',')[tIdx]?.trim())
     if(Number.isFinite(v)&&v>0&&v<1e5)csvTrackSum+=v
    }
   }
  }
  const sensorZ=Number(Math.max(Number.isFinite(envZMax)?envZMax+5:10,csvTrackSum>0?csvTrackSum:50).toFixed(6))
  const halfWidth=Number(Math.max(6,Number.isFinite(envDiam)&&envDiam>0?envDiam*0.6:12).toFixed(4))
  const importedModels=Array.isArray(frag.optical_models)?frag.optical_models:[]
  if(importedModels.length===0)throw new Error('CSV prescription import produced zero optical models.')
  const importedMaterials=Array.isArray(frag.model_materials)&&frag.model_materials.length>0
   ?frag.model_materials
   :[{material_id:'air-ref',dispersion:{kind:'CONSTANT',n:'1.0'}}]
  const assembledProject={
   schema:'opensci.project',
   project_schema_version:'2.0',
   components:[
    {
     instance_id:'SRC',
     optical_role:'source',
     custom_part:{custom_part_key:'csv-alignment-beam',description:`Axial alignment beam for ${sourceLabel}.`},
     nominal_pose:{position_mm:[0,0,-20],quaternion_wxyz:[1,0,0,0]},
     selected_parameters:[],
     retained_dofs:[],
     source_model:{
      model_kind:'GAUSSIAN_BEAM',
      wavelength_nm:587.56,
      power_w:0.001,
      waist_radius_mm:1.0,
      waist_position_mm:0.0,
      m2:1.0,
      polarization:{kind:'LINEAR',angle_deg:0.0},
     },
    },
    {
     instance_id:'LENS',
     optical_role:'lens',
     custom_part:{custom_part_key:'imported-lens',description:`Imported prescription: csv-surface-table/1 (${sourceLabel})`},
     nominal_pose:{position_mm:[0,0,0],quaternion_wxyz:[1,0,0,0]},
     selected_parameters:[],
     retained_dofs:[],
     optical_model_id:'imported_lens',
    },
   ],
   observations:[
    {
     observation_id:'sensor',
     pose:{position_mm:[0,0,sensorZ],quaternion_wxyz:[1,0,0,0]},
     aperture:{shape:'rectangle',half_width_mm:halfWidth,half_height_mm:halfWidth},
     absorbing:false,
     medium:'air',
    },
   ],
   targets:[],
   materials:[],
   optical_models:importedModels,
   model_materials:importedMaterials,
  }
  await writeFile(project,JSON.stringify(assembledProject,null,2),'utf8')
  const chkRes=await this.engine.command(['project','check',project],directory,undefined,signal)
  if(chkRes.cancelled)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
  if(chkRes.exitCode!==0||chkRes.truncated){
   throw new Error(`Imported CSV project failed os-optics project check: ${(chkRes.stderr||chkRes.stdout).slice(0,1500)}`)
  }
  const chkJson=JSON.parse(chkRes.stdout)
  const audit={
   status:'IMPORTED',
   format:'csv-surface-table/1',
   model_id:'imported_lens',
   instance_id:'LENS',
   project_hash:chkJson.project_hash,
   audit:{
    reader:'os-optics.project.import-prescription (csv-surface-table/1)',
    glass_source:'catalog',
    sensor_z_mm:sensorZ,
    report:frag.report,
   },
  }
  await writeFile(join(directory,'import-audit.json'),JSON.stringify(audit,null,2),'utf8')
  return {projectPath:project,audit}
 }
 async importPrescription(source:string){
  const ext=extname(source).toLowerCase()
  if(!['.zmx','.seq','.len','.csv'].includes(ext))throw new Error('Select a ZMX, SEQ, LEN or CSV (csv-surface-table/1) prescription.')
  const directory=await this.stage(),project=join(directory,'project.json')
  const st=await lstat(source);if(!st.isFile()||st.isSymbolicLink()||st.size>8*1024*1024)throw new Error('Prescription must be a regular file below 8 MiB.')
  const bytes=await readFile(source)
  if(ext==='.csv'){
   let compiled:{projectPath:string;audit:any}
   try{compiled=await this.compileCsvPrescriptionToDirectory(bytes,basename(source),directory)}
   catch(e){await writeFile(join(directory,'import-refusal.json'),JSON.stringify({sourceName:basename(source),sourceSha256:sha256(bytes),format:'csv-surface-table/1',error:e instanceof Error?e.message:'Refused'},null,2));throw e}
   return this.remember(directory,compiled.projectPath,'import',compiled.audit,{sourceName:basename(source),sourceSha256:sha256(bytes),format:'csv-surface-table/1',audit:compiled.audit,notice:'Imported via Engine csv-surface-table/1 with catalog glass lookup. Review sensor axial placement, aperture stop, and wavelength band before sign-off.'})
  }
  const input=join(directory,`source${ext}`)
  await writeFile(input,bytes,{flag:'wx'})
  let audit:any
  try {audit=await this.command('os_optics_kit',['import-prescription',input,'--out',project,'--audit','--unknown-glass','refuse'])}
  catch(e){await writeFile(join(directory,'import-refusal.json'),JSON.stringify({sourceName:basename(source),sourceSha256:sha256(bytes),error:e instanceof Error?e.message:'Refused'},null,2));throw e}
  if(audit.status!=='IMPORTED'||!audit.audit?.reader)throw new Error('Missing Engine import audit; activation refused.')
  await writeFile(join(directory,'import-audit.json'),JSON.stringify(audit,null,2))
  return this.remember(directory,project,'import',audit,{sourceName:basename(source),sourceSha256:sha256(bytes),audit,notice:'Source rights remain with its owner. Reader warnings and approximations are not compatibility certification.'})
 }
 get(token:string){const item=this.previews.get(token);if(!item)throw new Error('Preview expired; inspect again.');return item}
 async saveNative(token:string,destination:string){
  if(extname(destination).toLowerCase()!=='.json')throw new Error('Choose a new .json filename.')
  const item=this.get(token),bytes=await readFile(item.project)
  if(sha256(bytes)!==item.preview.sha256)throw new Error('Preview changed; inspect again.')
  inspectBytes(bytes)
  await safeResourcePath(dirname(destination),basename(destination))
  const destinations=[`${destination}.notices.json`,destination]
  for(const path of destinations){try{await lstat(path);throw Object.assign(new Error('JSON copy and notices require new destinations.'),{code:'EEXIST'})}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}}
  const directory=await mkdtemp(join(dirname(destination),'.rimeoptics-preview-')),created:{source:string;destination:string}[]=[]
  try{
   await writeFile(join(directory,'project.json'),bytes,{flag:'wx'})
   await writeFile(join(directory,'notices.json'),item.notices,{flag:'wx'})
   for(const [from,to] of [[join(directory,'project.json'),destination],[join(directory,'notices.json'),`${destination}.notices.json`]]){await link(from,to);created.push({source:from,destination:to})}
   return destination
  }catch(e){
   const failures:unknown[]=[]
   for(const file of created){
    try{
     const [source,target]=await Promise.all([lstat(file.source,{bigint:true}),lstat(file.destination,{bigint:true})])
     if(source.dev===target.dev&&source.ino!==0n&&source.ino===target.ino&&!target.isSymbolicLink())await rm(file.destination)
    }catch(rollback){if((rollback as NodeJS.ErrnoException).code!=='ENOENT')failures.push(rollback)}
   }
   if(failures.length)throw new AggregateError([e,...failures],'JSON copy failed and rollback was incomplete.')
   throw e
  }finally{await rm(directory,{recursive:true,force:true})}
 }
 async publish(token:string,destination:string){
  if(extname(destination).toLowerCase()!=='.json')throw new Error('Choose a NEW .json native project filename.')
  const item=this.get(token),bytes=await readFile(item.project)
  if(sha256(bytes)!==item.preview.sha256)throw new Error('Preview changed; inspect again.')
  inspectBytes(bytes)
  // New JSON + immutable origin sidecar, no overwrite. Hard links publish fully written
  // same-volume staging files exclusively; rollback removes only our newly linked files.
  await safeResourcePath(dirname(destination),basename(destination))
  for(const path of [`${destination}.notices.json`,destination]){try{await lstat(path);throw Object.assign(new Error('JSON copy and notices require new destinations.'),{code:'EEXIST'})}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}}
  const directory=await mkdtemp(join(dirname(destination),'.rimeoptics-handoff-')),created:string[]=[]
  try{
   await writeFile(join(directory,'project.json'),bytes,{flag:'wx'})
   await writeFile(join(directory,'notices.json'),item.notices,{flag:'wx'})
   for(const [from,to] of [[join(directory,'notices.json'),`${destination}.notices.json`],[join(directory,'project.json'),destination]]){await link(from,to);created.push(to)}
   return destination
  }catch(e){for(const p of created)await rm(p,{force:true});throw e}finally{await rm(directory,{recursive:true,force:true})}
 }
 async exportProject(
  project:string,
  bytes:Buffer,
  destination:string,
  format:'zmx'|'manufacturing'|'tolerance-report',
  configuration:string|null,
  toleranceCtx?:{
   mode:'kit-targets'|'sensor-mtf'
   report:import('../shared/tolerance').ToleranceNormalizedReport
   studyDir:string
   sensitivityStudyDir?:string
   samplesCsv:Buffer|null
   histogramSvg:string
  },
  signal?:AbortSignal,
 ){
  if(signal?.aborted)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
  validateInterop({kind:'export',format,configuration})
  await safeResourcePath(dirname(destination),basename(destination))
  try{await lstat(destination);throw Object.assign(new Error('Export requires a NEW directory.'),{code:'EEXIST'})}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
  const stage=await mkdtemp(join(dirname(destination),'.rimeoptics-export-'))
  try{
   if(signal?.aborted)throw Object.assign(new Error('The operation was aborted.'),{name:'AbortError'})
   const input=join(stage,'input.json');await writeFile(input,bytes,{flag:'wx'})
   const output=join(stage,'output')
   let reply:any
   let loss:any
   if(format==='tolerance-report'){
    if(!toleranceCtx)throw new Error('Run a Monte Carlo tolerance study first before exporting a tolerance report.')
    if(toleranceCtx.mode==='kit-targets'){
     const args=['export','tolerance-report',input,'--tolerance',toleranceCtx.studyDir,...(toleranceCtx.sensitivityStudyDir?['--sensitivity',toleranceCtx.sensitivityStudyDir]:[]),'--out',output]
     reply=await this.command('os_optics_kit',args,stage,true,signal)
     loss=JSON.parse(await readFile(join(output,'loss-log.json'),'utf8'))
     await writeFile(join(output,'tolerance-histogram.svg'),toleranceCtx.histogramSvg,'utf8')
     if(toleranceCtx.samplesCsv)await writeFile(join(output,'samples.csv'),toleranceCtx.samplesCsv)
    }else{
     await mkdir(output,{recursive:true})
     const rep=toleranceCtx.report
     loss={
      schema:'rimeoptics.tolerance_export_audit',
      export:'tolerance-report',
      status:'EXPORTED',
      mode:'sensor-mtf',
      note:'Evaluated via deterministic PCG64 sensor_imaging worst-field polychromatic MTF; excludes ghost reflections and scattering.',
      entries:[],
     }
     const mdLines=[
      `# Tolerance Yield Report — ${rep.metricLabel}`,
      '',
      `- **Budget Tier**: \`${rep.tier}\``,
      `- **PCG64 Seed**: \`${rep.seed}\``,
      `- **Sample Denominator**: plotted ${rep.evaluatedSamples} of ${rep.requestedSamples} values (PASS=${rep.counts.pass}, FAIL=${rep.counts.fail}, OUT_OF_MODEL=${rep.counts.outOfModel}, ERROR=${rep.counts.error})`,
      `- **Target Bounds**: [${rep.bounds.minimum ?? '—'}, ${rep.bounds.maximum ?? '—'}]`,
      `- **Nominal Value**: ${rep.nominalValue ?? '—'}`,
      `- **As-Built Yield**: ${rep.asBuilt?.passCount ?? 0} / ${rep.requestedSamples} (${((rep.asBuilt?.passFraction ?? 0) * 100).toFixed(1)}%), Q05=${rep.asBuilt?.quantiles.p05 ?? '—'}, Q50=${rep.asBuilt?.quantiles.p50 ?? '—'}`,
      ...(rep.compensated ? [`- **Focus-Shim Compensated Yield**: ${rep.compensated.passCount} / ${rep.requestedSamples} (${(rep.compensated.passFraction * 100).toFixed(1)}%), Q05=${rep.compensated.quantiles.p05 ?? '—'}, Q50=${rep.compensated.quantiles.p50 ?? '—'}`] : []),
      '',
     ]
     reply={ok:true,status:'EXPORTED',mode:'sensor-mtf',taskId:rep.taskId}
     await writeFile(join(output,'tolerance-report.json'),JSON.stringify(rep,null,2),'utf8')
     await writeFile(join(output,'tolerance-report.md'),mdLines.join('\n'),'utf8')
     await writeFile(join(output,'tolerance-histogram.svg'),toleranceCtx.histogramSvg,'utf8')
     if(toleranceCtx.samplesCsv)await writeFile(join(output,'samples.csv'),toleranceCtx.samplesCsv)
     await writeFile(join(output,'loss-log.json'),JSON.stringify(loss,null,2),'utf8')
    }
   }else{
    reply=await this.command('os_optics_kit',['export',format,input,'--out',output,...(configuration?['--configuration',configuration]:[])],stage,true,signal)
    loss=JSON.parse(await readFile(join(output,'loss-log.json'),'utf8'))
   }
   if(!['REFUSED','EXACT','DEGRADED','EXPORTED','INVALID'].includes(loss.status)&&!loss.entries)throw new Error('Missing conversion loss audit.')
   const notices=await readNotices(project)
   if(notices)await writeFile(join(output,'origin.notices.json'),notices)
   await writeFile(join(output,'native-input.json'),bytes)
   await writeFile(join(output,'rimeoptics-export.json'),JSON.stringify({nativeSha256:sha256(bytes),configuration,reply,claim:'Coaxial subset only; no commercial software compatibility certification.',resources:resourceReferences(inspectBytes(bytes))},null,2))
   // All files, including refusal evidence, publish together. No active-project mutation.
   await rename(output,destination)
   return {reply,loss,files:await readdir(destination)}
  }finally{await rm(stage,{recursive:true,force:true})}
 }
}
