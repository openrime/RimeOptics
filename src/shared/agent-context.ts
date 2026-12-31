import type { Locale } from './i18n'

export interface DesignBrief {
  kind: 'imaging' | 'free_space'
  eflMm: string
  fNumber: string
  imageFormat: '' | 'full_frame' | 'aps_c' | 'one_inch'
  band: '' | 'visible' | 'near_infrared'
  maxTtlMm: string
  notes: string
}

export interface PinnedResourceRef {
  kind: 'lens' | 'case'
  id: string
  configuration: string | null
  title: string
  summary?: string
}

export interface AgentWorkbenchContext {
  activeProject: {
    sessionId: string
    name: string
    schemaVersion: string
    componentCount: number
    modelCount: number
    observationCount: number
    configurations: string[]
    selectedEntityId: string | null
  } | null
  latestRun: {
    taskId: string
    exitCode: number | null
    inputSha256: string
    activeConfiguration?: string
  } | null
  pinnedResource: PinnedResourceRef | null
  brief: DesignBrief
}

export const DEFAULT_DESIGN_BRIEF: DesignBrief = {
  kind: 'imaging',
  eflMm: '',
  fNumber: '',
  imageFormat: '',
  band: 'visible',
  maxTtlMm: '',
  notes: '',
}

export interface VisualLensCriteriaPatch {
  keyword?: string
  designType?: string
  imageFormat?: string
  structure?: string
  application?: string
  band?: string
  eflMin?: string
  eflMax?: string
  targetEfl?: string
  fNumberMax?: string
  ttlMax?: string
  sort?: 'relevance' | 'efl_asc' | 'efl_desc' | 'fnum_asc' | 'ttl_asc'
}

export function briefToVisualCriteria(brief: DesignBrief): VisualLensCriteriaPatch {
  const efl = Number(brief.eflMm)
  const hasEfl = brief.eflMm.trim() !== '' && Number.isFinite(efl) && efl > 0
  const low = hasEfl ? String(Math.max(0.5, Number((efl * 0.7).toFixed(2)))) : ''
  const high = hasEfl ? String(Number((efl * 1.35).toFixed(2))) : ''
  return {
    keyword: '',
    designType: brief.kind === 'imaging' ? 'camera_lens' : '',
    imageFormat: brief.imageFormat,
    band: brief.band,
    targetEfl: hasEfl ? String(efl) : '',
    eflMin: low,
    eflMax: high,
    fNumberMax: brief.fNumber.trim(),
    ttlMax: brief.maxTtlMm.trim(),
    sort: 'relevance',
  }
}

export function buildAgentPromptBrief(context: AgentWorkbenchContext, locale: Locale): string {
  const zh = locale === 'zh-CN'
  const lines: string[] = []
  if (zh) {
    lines.push('请结合当前 RimeOptics 工作台上下文与 os-optics / os-optics-kit / os-optics-lens 工具链协助完成光学设计与验证：')
  } else {
    lines.push('Assist with optical design and verification using the active RimeOptics workbench context and os-optics / os-optics-kit / os-optics-lens:')
  }
  if (context.activeProject) {
    const p = context.activeProject
    lines.push(zh
      ? `- 当前活动项目：${p.name}（schema ${p.schemaVersion}，组件 ${p.componentCount}，光学模型 ${p.modelCount}，观察面 ${p.observationCount}${p.configurations.length ? `，构型 ${p.configurations.join(', ')}` : ''}${p.selectedEntityId ? `，当前选中实体 ${p.selectedEntityId}` : ''}）`
      : `- Active Project: ${p.name} (schema ${p.schemaVersion}, components ${p.componentCount}, models ${p.modelCount}, observations ${p.observationCount}${p.configurations.length ? `, configurations ${p.configurations.join(', ')}` : ''}${p.selectedEntityId ? `, selected ${p.selectedEntityId}` : ''})`)
  } else {
    lines.push(zh ? '- 当前活动项目：尚未打开（准备新建或从资源库挑选起点）' : '- Active Project: none open (creating or selecting a starting point)')
  }
  if (context.pinnedResource) {
    const r = context.pinnedResource
    lines.push(zh
      ? `- 参考起点资源：[${r.kind === 'lens' ? '镜头处方库' : 'Kit 案例'}] ${r.id}${r.configuration ? ` (构型 ${r.configuration})` : ''} — ${r.title}`
      : `- Reference Starting Resource: [${r.kind}] ${r.id}${r.configuration ? ` (config ${r.configuration})` : ''} — ${r.title}`)
  }
  if (context.latestRun) {
    lines.push(zh
      ? `- 最近一次计算：task ${context.latestRun.taskId}（退出码 ${context.latestRun.exitCode ?? 'unknown'}，输入 SHA-256 ${context.latestRun.inputSha256.slice(0, 12)}…）`
      : `- Latest Calculation: task ${context.latestRun.taskId} (exit ${context.latestRun.exitCode ?? 'unknown'}, input SHA-256 ${context.latestRun.inputSha256.slice(0, 12)}…)`)
  }
  const b = context.brief
  const specItems = [
    b.kind === 'imaging' ? (zh ? '成像镜头系统' : 'Imaging lens') : (zh ? '自由空间光路' : 'Free-space optical bench'),
    b.eflMm.trim() ? `EFL ≈ ${b.eflMm.trim()} mm` : '',
    b.fNumber.trim() ? `F/# ≤ ${b.fNumber.trim()}` : '',
    b.imageFormat ? `Format: ${b.imageFormat}` : '',
    b.band ? `Band: ${b.band}` : '',
    b.maxTtlMm.trim() ? `TTL ≤ ${b.maxTtlMm.trim()} mm` : '',
  ].filter(Boolean)
  lines.push(zh ? `- 目标光学规格：${specItems.join(' · ')}` : `- Target Optical Brief: ${specItems.join(' · ')}`)
  if (b.notes.trim()) {
    lines.push(zh ? `- 补充设计要求：${b.notes.trim()}` : `- Additional Requirements: ${b.notes.trim()}`)
  }
  return lines.join('\n')
}
