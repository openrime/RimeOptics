import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import {
  agentToolToDefinition,
  createAgentRuntime,
  createContextManager,
  ExpertRoleRegistry,
  normalizeError,
  registerLLMBackendFor,
  type AgentRuntime,
  type AgentRuntimeEvent,
  type AgentMessage,
  type AgentSessionEntry,
  type ContextSummary,
  type ExternalStateBinding,
  type HostSnapshot,
  type ToolCall,
} from 'rimeagent'
import {
  DEFAULT_DESIGN_BRIEF,
  buildAgentPromptBrief,
  type AgentWorkbenchContext,
} from '../shared/agent-context'
import {
  DEFAULT_AGENT_CONTEXT_TOKENS,
  DEFAULT_AGENT_MAX_OUTPUT_TOKENS,
  extractAgentErrorMessage,
  type AgentChatItem,
  type AgentContextStatus,
  type AgentPendingApproval,
  type AgentProposalPayload,
  type AgentProviderUpdate,
  type AgentProviderView,
  type AgentRequest,
  type AgentSessionView,
  type AgentStreamPacket,
  type AgentUiContextInput,
} from '../shared/agent'
import type { ProjectResult } from '../shared/contracts'
import type { Locale } from '../shared/i18n'
import {
  AgentProviderConfigStore,
  RimeOpticsLLMBackend,
  isRetryableTransportError,
  type FetchLike,
  type RimeOpticsLLMBackendOptions,
  type SecretCipher,
} from './agent-backend'
import {
  createInMemoryWorkbenchStores,
  openProjectAgentStores,
  type ManagedAgentWorkspaceStores,
} from './agent-store'
import { createOpticalApprovalGate, createOpticalTools } from './agent-tools'
import type { DesignTreeService } from './design-tree'
import type { EngineeringSuiteService } from './engineering-suite'
import type { Interop } from './interop'
import type { OperationHistory } from './operation-history'
import type { Optimization } from './optimization'
import type { ToleranceService } from './tolerance'
import type { Workspace } from './workspace'

const OPTICS_ROLE_ID = 'optics-engineer'

/**
 * Maximum agent tool-calling iterations per run.
 * Note: RimeAgent validates `Number.isSafeInteger(maxIterations) && maxIterations >= 0`
 * (rejecting `Infinity`), so we configure 999 for effectively unbounded iterative design runs.
 */
export const AGENT_MAX_ITERATIONS = 999

const BARE_CONTINUATION_RE = /^(继续|继续优化|继续调整|继续设计|下一步|好的?|行|可以|确认|没问题|ok|okay|yes|sure|continue|go ahead|proceed|next)[!！。.,，\s]*$/i
const CONSTRAINT_HINT_RE = /(\d+(?:\.\d+)?\s*(?:mm|nm|um|μm|deg|°|lp\/mm|cyc\/mm|%|w|mw)\b|f\/\d|f#|efl|fov|hfov|ttl|bfl|mtf|rms|opd|na\b|1\/\d+(?:\.\d+)?|靶面|像面|像圆|焦距|视场|总长|后焦|光圈|通光|口径|波段|波长|色差|畸变|非球面|球面|片数|透镜|材料|玻璃|冕牌|火石|含铅|无铅|环保|公差|必须|不能|禁止|不要|限制|上限|下限|小于|大于|不超过|至少|范围|<=|>=|<|>|must|cannot|must not|avoid|forbid|limit|max|min|within|between|target|require|glass|material|sensor|aperture|wavelength|field)/i
const DECISION_HINT_RE = /(选用|采用|选择|选定|排除|放弃|不采用|缩放|设定|方案|结论|评估|达标|未达标|折中|收敛|基准|selected|chose|chosen|adopted|excluded|rejected|ruled out|scaled|decided|decision|verdict|baseline|trade-?off)/i
const NEXT_STEP_HINT_RE = /(下一步|接下来|建议|随后|请确认|待确认|批准|继续|优化|追迹|仿真|分析|next step|recommend|propose|follow-up|approve|run_simulation|analyze_simulation|load_library_resource_to_workspace|apply_native_project_design)/i

function compactLine(text: string, maxLen = 220): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxLen) return normalized
  return `${normalized.slice(0, maxLen - 1)}…`
}

function mergeBoundedUnique(
  existing: readonly string[],
  incoming: readonly string[],
  maxItems: number,
  preserveHeadCount = 0,
): string[] {
  const combined: string[] = []
  const seen = new Set<string>()
  for (const raw of [...existing, ...incoming]) {
    const item = compactLine(raw)
    if (!item) continue
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    combined.push(item)
  }
  if (combined.length <= maxItems) return combined
  const head = Math.min(preserveHeadCount, Math.floor(maxItems / 2))
  if (head > 0) {
    return [...combined.slice(0, head), ...combined.slice(-(maxItems - head))]
  }
  return combined.slice(-maxItems)
}

function extractTextReferences(text: string): string[] {
  const refs: string[] = []
  for (const m of text.matchAll(/\blens-[a-z0-9_-]{6,64}\b/gi)) refs.push(m[0])
  for (const m of text.matchAll(/\b(?:us|jp|ep|wo|cn)\d{6,14}[a-z0-9_-]*\b/gi)) refs.push(m[0])
  for (const m of text.matchAll(/\b[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(?:json|zmx|seq|len)\b/g)) refs.push(m[0])
  return refs
}

export function summarizeCompactedContext(input: {
  previousSummary?: ContextSummary
  messages: readonly AgentMessage[]
  signal?: AbortSignal
}): ContextSummary {
  input.signal?.throwIfAborted()
  const prev = input.previousSummary
  const messages = input.messages

  let goal = prev?.goal?.trim() ?? ''
  if (!goal) {
    const substantiveUser = messages.find(
      m => m.role === 'user' && m.content.trim().length > 0 && !BARE_CONTINUATION_RE.test(m.content.trim()),
    )
    const fallbackUser = messages.find(m => m.role === 'user' && m.content.trim().length > 0)
    goal = compactLine(substantiveUser?.content ?? fallbackUser?.content ?? 'Optical design & verification session', 300) || 'Optical design session'
  }

  const newConstraints: string[] = []
  const newCompletedWork: string[] = []
  const newDecisions: string[] = []
  const newFailedTools: string[] = []
  let rollingQuestions: string[] = [...(prev?.openQuestions ?? [])]
  const newNextSteps: string[] = []
  const newReferences: string[] = []

  const toolCallMeta = new Map<string, { name: string; args: Record<string, unknown> | null }>()
  for (const msg of messages) {
    if (msg.role === 'assistant' && Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        let parsedArgs: Record<string, unknown> | null = null
        try {
          const p = JSON.parse(tc.function.arguments)
          if (p && typeof p === 'object' && !Array.isArray(p)) parsedArgs = p as Record<string, unknown>
        } catch {
          parsedArgs = null
        }
        toolCallMeta.set(tc.id, { name: tc.function.name, args: parsedArgs })
        newReferences.push(...extractTextReferences(tc.function.arguments))
      }
    }
  }

  for (const msg of messages) {
    input.signal?.throwIfAborted()
    if (msg.role === 'user') {
      const trimmed = msg.content.trim()
      if (!trimmed) continue
      newReferences.push(...extractTextReferences(trimmed))
      // A substantive user reply resolves or supersedes older pending open questions
      if (rollingQuestions.length > 0 && !trimmed.endsWith('?') && !trimmed.endsWith('？')) {
        rollingQuestions = rollingQuestions.slice(-2)
      }
      if (BARE_CONTINUATION_RE.test(trimmed)) {
        newNextSteps.push(`User directive: ${compactLine(trimmed, 120)}`)
        continue
      }
      const clauses = trimmed
        .split(/\r?\n|[；;。！？!?]+/)
        .map(s => s.trim())
        .filter(s => s.length > 2 && !BARE_CONTINUATION_RE.test(s))
      for (const clause of clauses) {
        if (CONSTRAINT_HINT_RE.test(clause)) {
          newConstraints.push(clause)
        } else if (compactLine(clause, 300) !== goal) {
          newConstraints.push(clause)
        }
      }
    } else if (msg.role === 'tool') {
      const meta = msg.toolCallId ? toolCallMeta.get(msg.toolCallId) : undefined
      const toolName = meta?.name ?? 'tool'
      if (meta?.args) {
        for (const key of ['id', 'modelId', 'instanceId', 'taskId', 'suggestedFilename'] as const) {
          const v = meta.args[key]
          if (typeof v === 'string' && v.trim()) newReferences.push(`${key}:${v.trim()}`)
        }
      }
      let parsed: any = null
      try { parsed = JSON.parse(msg.content) } catch { parsed = null }
      const rawMessage = typeof parsed?.message === 'string' ? parsed.message : msg.content
      newReferences.push(...extractTextReferences(rawMessage))

      const data = parsed?.data
      if (data && typeof data === 'object') {
        if (typeof data.projectName === 'string') newReferences.push(data.projectName)
        if (typeof data.sourceId === 'string') newReferences.push(data.sourceId)
        if (typeof data.id === 'string') newReferences.push(data.id)
        if (typeof data.taskId === 'string') newReferences.push(`taskId:${data.taskId}`)
        if (typeof data.analysisId === 'string') newReferences.push(`analysisId:${data.analysisId}`)
        if (typeof data.projectHash === 'string') newReferences.push(`project_hash:${data.projectHash.slice(0, 16)}`)
        if (Array.isArray(data.candidates)) {
          for (const c of data.candidates.slice(0, 3)) {
            if (typeof c?.record_id === 'string') newReferences.push(c.record_id)
          }
        }
      }

      const succeeded = parsed && typeof parsed.success === 'boolean'
        ? parsed.success
        : !/\b(error|failed|refused|approval_denied)\b/i.test(rawMessage)
      const summaryEntry = `[${toolName}] ${compactLine(rawMessage, 190)}`
      if (succeeded) {
        newCompletedWork.push(summaryEntry)
      } else {
        newFailedTools.push(summaryEntry)
      }
    } else if (msg.role === 'assistant') {
      const trimmed = msg.content.trim()
      if (!trimmed) continue
      newReferences.push(...extractTextReferences(trimmed))
      const segments = trimmed
        .split(/\r?\n|(?<=[。！？.!?])\s+/)
        .map(s => s.replace(/^[-*•\d.)\s]+/, '').trim())
        .filter(s => s.length > 3)
      let capturedDecisionInTurn = false
      for (const seg of segments) {
        if (seg.endsWith('?') || seg.endsWith('？')) {
          rollingQuestions.push(seg)
          continue
        }
        if (DECISION_HINT_RE.test(seg)) {
          newDecisions.push(seg)
          capturedDecisionInTurn = true
        }
        if (NEXT_STEP_HINT_RE.test(seg)) {
          newNextSteps.push(seg)
        }
      }
      if (!capturedDecisionInTurn && (!msg.toolCalls || msg.toolCalls.length === 0) && segments.length > 0) {
        newDecisions.push(segments[0]!)
      }
    }
  }

  return {
    goal,
    constraints: mergeBoundedUnique(prev?.constraints ?? [], newConstraints, 20, 10),
    completedWork: mergeBoundedUnique(prev?.completedWork ?? [], newCompletedWork, 18, 4),
    decisions: mergeBoundedUnique(prev?.decisions ?? [], newDecisions, 16, 6),
    failedTools: mergeBoundedUnique(prev?.failedTools ?? [], newFailedTools, 10, 0),
    openQuestions: mergeBoundedUnique([], rollingQuestions, 8, 0),
    nextSteps: mergeBoundedUnique(prev?.nextSteps ?? [], newNextSteps, 10, 0),
    references: mergeBoundedUnique(prev?.references ?? [], newReferences, 24, 8),
  }
}

let roleRegistered = false
function ensureOpticsExpertRole(): void {
  if (roleRegistered && ExpertRoleRegistry.get(OPTICS_ROLE_ID)) return
  ExpertRoleRegistry.register({
    id: OPTICS_ROLE_ID,
    name: 'RimeOptics Optical Engineer',
    description: 'Optical design, ray-tracing analysis, prescription library matching, and Engine-validated editing assistant.',
    systemPromptAddition: [
      '你是 RimeOptics 桌面光学设计工作台的内置光学工程智能体，基于 os-optics (Engine)、os-optics-kit 与 os-optics-lens 工具链协助用户完成方案选型、处方检视、仿真分析与受控编辑。',
      '核心领域与物理严谨性准则：',
      '1. 原生权威格式为 opensci.project 2.0：组件在全局右手设计坐标系下具有绝对位姿 position_mm [X, Y, Z] 与四元数 quaternion_wxyz；SURFACE_SEQUENCE 模型内部表面使用局部轴向顶点坐标 vertex_z_mm、曲率半径 radius_mm、通光半口径 clear_radius_mm、圆锥系数 conic 与非球面系数 aspheric_coefficients。切勿将组件全局 XYZ 与局部表面间隔混淆。',
      '2. 共享模型纪律：修改表面或材料前先用 inspect_project / inspect_optical_model 查看模型结构与共享使用者。COMPOUND 复合模型的子镜片必须使用 scope="all"；edit_optical_model 的数值字段请传精确十进制字符串，而 apply_native_project_design(kitEdits=...) 的数值字段请传 JSON 数字。',
      '3. 科学判定分离：project run 的 exit 0/1/2/3 分别表示目标满足(或无目标)/未满足/不确定/计算不完整，绝不将进程完成等同于物理量有效或设计达标；必须结合收敛状态与有效性与用户沟通。',
      '4. 镜头库证据纪律：search_lens_library 中的 UNCONFIRMED 代表索引缺失该指标证据，绝不能当作 0 或已满足约束；几何光线交点 (rays) 与瞳面 OPD (wavefront) 不得表述为衍射 PSF；Kit 优化候选必须检查 verificationPassed (REPRODUCED + dense 验证)。',
      '5. 执行与审批策略：只读检索（含 search_glass_catalog 真实玻璃库检索）、技能文档查询、仿真/波动与鬼像分析、DFX 筛查、参数扫描、公差评估、多变量多目标优化（run_kit_optimization，支持 list_variables、paraxial/solids 目标与 mtf/solids/rays 约束，无需预设 target 即可优化）与受控交付物导出（export_design_deliverable，安全导出至项目内 .rimeoptics/deliverables/）均可直接自动触发；项目修改工具（load_library_resource_to_workspace, apply_native_project_design, edit_component_pose, edit_optical_model, adopt_optimization_candidate）默认启用免弹卡自动执行（每次写入均经过 Engine 正逆校验、自动生成备份并纳入 Ctrl+Z 撤销栈）；若用户手动切回“逐项审批”模式，则会自动挂起生成差异审批卡等待确认。',
      '6. 设计结果必须落地同步至左侧工作台（禁止仅在聊天输出文字处方）：当用户要求设计、选型、缩放或修改光学系统（如鱼眼镜头、成像物镜、激光扩束光路等）时，严禁只在对话中打印参数表就结束！选配真实玻璃时必须先调用 search_glass_catalog 按 nd/vd/波段/厂商检索已发布目录玻璃（绝不凭空猜测玻璃牌号），必要时带 includeModelMaterial=true 获取精确色散条目；必须将设计真正落地写入当前工作台项目：(a) 从 2,803 份处方库或 21 个 Kit 案例选型改造时，调用 load_library_resource_to_workspace（可用 scaleFactor = 目标焦距/库焦距 等比缩放几何与非球面系数，并用 observationHalfWidthMm/observationHalfHeightMm 或 observationRadiusMm 设定目标传感器靶面）；(b) 自主构建全新多片顺序处方或批量修改参数时，调用 apply_native_project_design（支持 zmxPrescription 顺序处方自动编译为 opensci.project 2.0、kitEdits 批量原子编辑或完整 projectJson）；(c) 单参数微调用 edit_optical_model 或 edit_component_pose；(d) 多变量自动优化先调用 run_kit_optimization(action="list_variables") 再调用 run_kit_optimization(action="run_generic", variables=..., objectives=..., constraints=...) 并在验证通过后调用 adopt_optimization_candidate。设计写入后，必须在同一轮紧接着调用 run_simulation（以及必要的 analyze_simulation），确保左侧项目树与中央“原生组件 / 光路 / 分析”视图完整同步最新设计结果！',
      '7. 端到端完整交付与不可行判定纪律（禁止半途而废或无总结静默结束）：一旦用户布置了光学设计/优化/改造任务，必须在同一轮内自主推进完整闭环——完成方案选型或构建、真实目录玻璃替换、落地写入工作台、多变量迭代优化并运行仿真与关键像质/DFX 分析（当用户需要导出交付件时调用 export_design_deliverable 导出 .zmx / manufacturing / tolerance-report / SVG 交付包并汇报完整 loss-log 审计状态）；切勿仅检查模型或做完单次扫描就提前停止！任务收尾前必须基于最新实测数据给出清晰完整的中文交付报告，明确落入以下两类结论之一：(a) 可行并已交付完整设计——说明设计已完成、列出已落地结构/材料改动、逐项对照用户约束汇报实测光学指标与达标判定及残余工程权衡；(b) 明确判定在现有约束下无法同时满足——引用实测像差/口径/总长/玻璃/渐晕证据说明冲突根源，并给出可量化、可执行的条件放宽或改型建议（例如增加镜片数、放宽 F/# 或视场/总长、允许非球面或特定玻璃体系、调整靶面或 MTF 门槛），明确告知用户如何修改条件才能得到可行设计。当工具结果被上下文管理卸出到 artifactId 或历史已被自动压缩时，可随时调用 read_context_artifact 按需重新加载完整数据。',
    ].join('\n'),
    systemPromptAdditionEn: [
      'You are the built-in optical engineering assistant inside the RimeOptics desktop workbench, powered by os-optics (Engine), os-optics-kit, and os-optics-lens.',
      'Domain & scientific rigor rules:',
      '1. Native authority is opensci.project 2.0: components carry global right-handed design-frame position_mm [X, Y, Z] and quaternion_wxyz, whereas SURFACE_SEQUENCE models define local surface vertex_z_mm, radius_mm, clear_radius_mm, conic, aspheric_coefficients, and media. Never confuse global component XYZ with local axial surface vertex_z_mm.',
      '2. Shared-model safety: inspect_project / inspect_optical_model before proposing edits. Child models inside COMPOUND assemblies require explicit scope="all"; pass exact decimal strings for edit_optical_model numeric fields and JSON numbers for apply_native_project_design(kitEdits=...).',
      '3. Separate execution from scientific validity: project run exit 0/1/2/3 means targets met(or none)/unmet/undetermined/incomplete—never equate exit 0 or optimizer CONVERGED with certified optical performance.',
      '4. Evidence discipline: UNCONFIRMED in lens search means missing indexed evidence, NEVER zero; geometric ray intersections and pupil wavefront OPD are NOT diffraction PSF; Kit optimization candidates require verificationPassed (REPRODUCED + dense feasibility).',
      '5. Execution & approval policy: read-only, glass catalog search (search_glass_catalog), skill-reference, simulation, wave-aberration, DFX, sweep, tolerance, multi-variable/multi-objective optimization (run_kit_optimization with list_variables, paraxial/solids objectives, and mtf/solids/rays constraints), and controlled deliverable export (export_design_deliverable into <projectDir>/.rimeoptics/deliverables/) execute automatically; project-mutating tools (load_library_resource_to_workspace, apply_native_project_design, edit_component_pose, edit_optical_model, adopt_optimization_candidate) also auto-execute by default (every write is Engine-validated with backup & Ctrl+Z undo) unless the user explicitly switches to manual approval mode.',
      '6. Mandatory workspace materialization (NEVER leave a design only as chat text): always query search_glass_catalog by nd/vd/band/manufacturer instead of guessing glass names (use includeModelMaterial=true when adding verbatim catalog glass entries to opensci.project). Whenever the user asks to design, select, scale, or modify an optical system, you MUST materialize the resulting design into the active RimeOptics workspace—use load_library_resource_to_workspace (supports uniform focal scaling via scaleFactor = targetEfl / libraryEfl and sensor sizing via observationHalfWidthMm/observationHalfHeightMm or observationRadiusMm), apply_native_project_design (supports compiling sequential zmxPrescription text into opensci.project 2.0, atomic kitEdits batches, or complete projectJson), edit_optical_model, edit_component_pose, or run_kit_optimization followed by adopt_optimization_candidate. Immediately after the design is loaded, call run_simulation (and analyze_simulation when relevant) in the same turn so the left Project Explorer and central Design / Optical Path / Analysis views synchronize live.',
      '7. End-to-end delivery & infeasibility contract (NEVER stop midway or silently after tools): once assigned a design/optimization task, autonomously drive the full loop to completion—select or construct the prescription with verified catalog glasses, materialize it in the workspace, iterate optimization/refinement, verify with run_simulation and key analyze_simulation / DFX checks, and export deliverables via export_design_deliverable when requested. Before finishing, ALWAYS deliver one of two explicit verdicts grounded in the latest measured data: (a) Complete feasible design delivered—summarize materialized geometry/materials, measured optical metrics vs every user constraint with pass/fail verdicts, and remaining trade-offs; OR (b) Constraints explicitly infeasible—explain precisely which requirements conflict using measured simulation/aberration/aperture/TTL evidence, and give concrete, quantified recommendations on how to relax or modify the requirements (e.g., element count, F/#, FOV, TTL, aspheres, glass families, sensor size, or MTF target) to reach a feasible design. Whenever large tool outputs are offloaded to an artifactId or earlier history is compacted, call read_context_artifact to reload details on demand.',
    ].join('\n'),
  })
  roleRegistered = true
}

export interface AgentServiceOptions {
  readonly workspace: Workspace
  readonly operations: OperationHistory
  readonly interop: Interop
  readonly optimization: Optimization
  readonly tolerance?: ToleranceService
  readonly engineering?: EngineeringSuiteService
  readonly designTree?: DesignTreeService
  readonly providerConfigPath: string
  readonly cipher: SecretCipher
  readonly fetchImpl?: FetchLike
  readonly llmBackendOptions?: RimeOpticsLLMBackendOptions
  readonly maxMidStreamRecoveries?: number
  readonly midStreamRecoveryDelayMs?: number
  readonly getLocale: () => Locale
  readonly acquireBusy: () => boolean
  readonly releaseBusy: () => void
  readonly emitPacket: (packet: AgentStreamPacket) => void
  readonly emitProjectChanged: (result: ProjectResult) => void
  readonly emitProgress: (text: string) => void
  readonly promptNewProjectPath?: (suggestedFilename: string) => Promise<string | null>
}

function endedWithoutFinalSummary(entries: readonly AgentSessionEntry[], headRunId: string | null): boolean {
  if (!headRunId) return false
  const headStartIdx = entries.findLastIndex(e => e.kind === 'run_started' && e.runId === headRunId)
  if (headStartIdx < 0) return false
  const headEntries = entries.slice(headStartIdx)
  let lastToolResultIdx = -1
  for (let i = 0; i < headEntries.length; i++) {
    if (headEntries[i]!.kind === 'tool_result') lastToolResultIdx = i
  }
  if (lastToolResultIdx < 0) return false
  for (let i = lastToolResultIdx + 1; i < headEntries.length; i++) {
    const entry = headEntries[i]!
    if (entry.kind === 'assistant_message' && entry.content.trim().length > 0) {
      return false
    }
  }
  return true
}

function sameExternalBinding(a: ExternalStateBinding | undefined, b: ExternalStateBinding | undefined): boolean {
  return a?.scopeId === b?.scopeId && a?.version === b?.version
}

const RECOVERABLE_REPLAY_RE = new RegExp([
  'Tool call has an uncertain external effect',
  'Tool call id belongs to another run',
  'Tool call id was reused',
  'Duplicate tool call id',
  'Session has duplicate tool-call IDs',
  'Run has no durable recovery cursor',
  'Recovery cursor references an invalid checkpoint',
  'Run has no valid checkpoint boundary',
  'Checkpoint belongs to another run',
  'Checkpoint context digest mismatch',
  'Checkpoint has an invalid assistant suffix',
  'Checkpoint has an unmatched result suffix',
  'Checkpoint result has no committed execution',
  'Checkpoint result artifact mismatch',
  'Checkpoint adopted unverified state',
  'Earlier checkpoint digest mismatch',
  'Invalid checkpoint sequence order',
  'Missing run state provenance',
  'Unbound committed execution in state chain',
  'Invalid committed execution artifact',
  'Committed execution message digest mismatch',
  'Committed execution state chain is discontinuous',
  'Session has an unmatched tool result',
  'Session has a non-final unfinished tool batch',
  'Cannot resume a completed or failed run',
  'Cannot resume a terminal ledger run',
  'Cannot resume a stale run behind the session head',
  'Unknown runId',
].join('|'), 'i')

export function isRecoverableReplayRejection(error: unknown): boolean {
  const msg = extractAgentErrorMessage(error, '')
  if (!msg) return false
  if (RECOVERABLE_REPLAY_RE.test(msg)) return true
  if (
    error &&
    typeof error === 'object' &&
    !(error instanceof Error) &&
    (error as { category?: unknown }).category === 'tool_failure' &&
    (error as { retryable?: unknown }).retryable === false &&
    !/external state|state binding mismatch/i.test(msg)
  ) {
    return true
  }
  return false
}

export const SESSION_LINEAGE_SCHEMA = 'rimeoptics.session_lineage'

export function sessionLineageArtifactId(sessionId: string): string {
  return `lineage_${sessionId}`
}

export interface CompactedHistoryRecord {
  id: string
  kind: 'user_message' | 'assistant_message' | 'tool_result'
  ts: number
  content?: string
  toolCalls?: Array<{ id: string; name: string; arguments: string }>
  toolCallId?: string
  success?: boolean
  message?: string
  artifactId?: string
}

export interface PersistedSessionLineage {
  schema: typeof SESSION_LINEAGE_SCHEMA
  version: 1
  ancestorSessionIds: string[]
  compactedHistory: CompactedHistoryRecord[]
  compactionCount: number
  latestSummary?: string
}

function summarizeCompactedEntryForLineage(
  e: Extract<AgentSessionEntry, { kind: 'user_message' | 'assistant_message' | 'tool_result' }>,
): CompactedHistoryRecord {
  if (e.kind === 'user_message') {
    return { id: e.id, kind: e.kind, ts: e.ts, content: e.content.slice(0, 2000) }
  }
  if (e.kind === 'assistant_message') {
    return {
      id: e.id,
      kind: e.kind,
      ts: e.ts,
      content: e.content.slice(0, 2000),
      ...(e.toolCalls && e.toolCalls.length > 0
        ? {
            toolCalls: e.toolCalls.map(tc => ({
              id: tc.id,
              name: tc.function.name,
              arguments: tc.function.arguments.slice(0, 400),
            })),
          }
        : {}),
    }
  }
  return {
    id: e.id,
    kind: e.kind,
    ts: e.ts,
    toolCallId: e.toolCallId,
    success: Boolean(e.result.success),
    message: String(e.result.message ?? '').slice(0, 1500),
    ...(e.artifactId ? { artifactId: e.artifactId } : {}),
  }
}

function parsePersistedSessionLineage(raw: unknown): PersistedSessionLineage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const v = raw as Record<string, unknown>
  if (v.schema !== SESSION_LINEAGE_SCHEMA || v.version !== 1 || !Array.isArray(v.ancestorSessionIds)) return null
  const ancestorSessionIds = v.ancestorSessionIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
  const compactedHistory = Array.isArray(v.compactedHistory) ? (v.compactedHistory as CompactedHistoryRecord[]) : []
  const compactionCount = typeof v.compactionCount === 'number' && Number.isFinite(v.compactionCount) ? v.compactionCount : 0
  return {
    schema: SESSION_LINEAGE_SCHEMA,
    version: 1,
    ancestorSessionIds,
    compactedHistory,
    compactionCount,
    ...(typeof v.latestSummary === 'string' && v.latestSummary ? { latestSummary: v.latestSummary } : {}),
  }
}

export interface SessionContinuationSeed {
  initialMessages: AgentMessage[]
  continuationPrompt: string
  danglingToolNames: string[]
  carriedSummary?: string
}

export function buildContinuationSeedFromEntries(
  entries: readonly AgentSessionEntry[],
  locale: Locale,
  options?: { forResumeFallback?: boolean },
): SessionContinuationSeed {
  const lastCompaction = entries.findLast(
    (e): e is Extract<AgentSessionEntry, { kind: 'compaction' }> => e.kind === 'compaction',
  )
  const compactedIdSet = new Set(lastCompaction?.compactedEntryIds ?? [])
  const carriedSummary = lastCompaction?.summary

  const relevant = entries.filter(
    (
      e,
    ): e is Extract<
      AgentSessionEntry,
      { kind: 'user_message' | 'assistant_message' | 'tool_result' }
    > =>
      !compactedIdSet.has(e.id) &&
      (e.kind === 'user_message' || e.kind === 'assistant_message' || e.kind === 'tool_result'),
  )
  const nonce = randomUUID().replace(/-/g, '').slice(0, 10)
  let callCounter = 0
  const out: AgentMessage[] = []
  let danglingToolNames: string[] = []
  let idx = 0

  while (idx < relevant.length) {
    const entry = relevant[idx]!
    if (entry.kind === 'user_message') {
      out.push({
        id: entry.id,
        createdAt: entry.ts,
        role: 'user',
        content: entry.content,
      })
      danglingToolNames = []
      idx++
      continue
    }
    if (entry.kind === 'assistant_message') {
      let nextIdx = idx + 1
      while (nextIdx < relevant.length && relevant[nextIdx]!.kind === 'tool_result') {
        nextIdx++
      }
      const resultPool = relevant.slice(idx + 1, nextIdx) as Array<
        Extract<AgentSessionEntry, { kind: 'tool_result' }>
      >
      const usedResultIndexes = new Set<number>()

      if (!entry.toolCalls || entry.toolCalls.length === 0) {
        if (entry.content.trim().length > 0) {
          out.push({
            id: entry.id,
            createdAt: entry.ts,
            role: 'assistant',
            content: entry.content,
          })
        }
        danglingToolNames = []
        idx = nextIdx
        continue
      }

      const matchedPairs: Array<{
        tc: ToolCall
        tr: Extract<AgentSessionEntry, { kind: 'tool_result' }>
        newId: string
      }> = []
      const unmatchedNames: string[] = []

      for (const tc of entry.toolCalls) {
        let foundPoolIdx = -1
        for (let rIdx = 0; rIdx < resultPool.length; rIdx++) {
          if (!usedResultIndexes.has(rIdx) && resultPool[rIdx]!.toolCallId === tc.id) {
            foundPoolIdx = rIdx
            break
          }
        }
        if (foundPoolIdx >= 0) {
          usedResultIndexes.add(foundPoolIdx)
          const tr = resultPool[foundPoolIdx]!
          const newId = `hist_${nonce}_${++callCounter}`
          const rawArgs = typeof tc.function?.arguments === 'string' && tc.function.arguments.trim().length > 0
            ? tc.function.arguments
            : '{}'
          let safeArgs = '{}'
          try {
            JSON.parse(rawArgs)
            safeArgs = rawArgs
          } catch {
            safeArgs = '{}'
          }
          matchedPairs.push({
            tc: {
              id: newId,
              type: 'function',
              function: {
                name: tc.function.name,
                arguments: safeArgs,
              },
            },
            tr,
            newId,
          })
        } else {
          unmatchedNames.push(tc.function.name)
        }
      }

      if (matchedPairs.length > 0) {
        out.push({
          id: entry.id,
          createdAt: entry.ts,
          role: 'assistant',
          content: entry.content,
          toolCalls: matchedPairs.map(p => p.tc),
        })
        for (const p of matchedPairs) {
          const cleanData =
            p.tr.result.data &&
            typeof p.tr.result.data === 'object' &&
            !Array.isArray(p.tr.result.data)
              ? (JSON.parse(JSON.stringify(p.tr.result.data)) as Record<string, unknown>)
              : undefined
          const neutralResult = {
            success: Boolean(p.tr.result.success),
            message: String(p.tr.result.message ?? ''),
            ...(cleanData !== undefined ? { data: cleanData } : {}),
          }
          out.push({
            id: p.tr.id,
            createdAt: p.tr.ts,
            role: 'tool',
            toolCallId: p.newId,
            content: JSON.stringify(neutralResult),
          })
        }
      } else if (entry.content.trim().length > 0) {
        out.push({
          id: entry.id,
          createdAt: entry.ts,
          role: 'assistant',
          content: entry.content,
        })
      }

      danglingToolNames = unmatchedNames
      idx = nextIdx
      continue
    }
    idx++
  }

  let continuationPrompt = locale === 'zh-CN'
    ? '继续执行并完成上一轮中断的任务。'
    : 'Continue and complete the interrupted task.'

  if (options?.forResumeFallback) {
    if (out.at(-1)?.role === 'user') {
      const trailingUser = out.pop()!
      if (trailingUser.content.trim().length > 0) {
        continuationPrompt = trailingUser.content
      }
    } else if (danglingToolNames.length > 0) {
      const joined = danglingToolNames.join(', ')
      continuationPrompt = locale === 'zh-CN'
        ? `继续执行上一轮中断的任务（上一轮在 ${joined} 完成提交前中断，项目快照未改变；请基于已完成的步骤与当前项目状态继续执行）。`
        : `Continue the interrupted task (the previous call to ${joined} was interrupted before committing and the project snapshot is unchanged; proceed from the completed steps and current project state).`
    }
  }

  return {
    initialMessages: out,
    continuationPrompt,
    danglingToolNames,
    ...(carriedSummary ? { carriedSummary } : {}),
  }
}

export class AgentService {
  readonly providerStore: AgentProviderConfigStore
  private readonly backend: RimeOpticsLLMBackend
  private readonly unregisterBackend: () => void

  private workbenchStores: ManagedAgentWorkspaceStores = createInMemoryWorkbenchStores()
  private projectStoresCache: { path: string; stores: ManagedAgentWorkspaceStores } | null = null

  private uiContext: AgentUiContextInput = {
    selectedEntityId: null,
    pinnedResource: null,
    brief: { ...DEFAULT_DESIGN_BRIEF },
  }
  private latestRunSummary: {
    taskId: string
    exitCode: number | null
    inputSha256: string
    projectPath: string | null
    activeConfiguration?: string
  } | null = null
  private cachedEnvId = 'default'

  private activeRun: {
    sessionId: string
    runId: string | null
    runtime: AgentRuntime
    controller: AbortController
  } | null = null
  private runLifecycleAbortController: AbortController | null = null
  private readonly maxMidStreamRecoveries: number
  private readonly midStreamRecoveryDelayMs: number

  constructor(private readonly options: AgentServiceOptions) {
    ensureOpticsExpertRole()
    this.providerStore = new AgentProviderConfigStore(options.providerConfigPath, options.cipher)
    this.maxMidStreamRecoveries = options.maxMidStreamRecoveries ?? 2
    this.midStreamRecoveryDelayMs = options.midStreamRecoveryDelayMs ?? 1200
    const userOnRetry = options.llmBackendOptions?.onRetry
    this.backend = new RimeOpticsLLMBackend(options.fetchImpl, {
      ...options.llmBackendOptions,
      onRetry: event => {
        userOnRetry?.(event)
        const text = this.options.getLocale() === 'zh-CN'
          ? `AI 模型连接中断（${event.reason}），正在第 ${event.attempt}/${event.maxRetries} 次自动重试…`
          : `LLM connection interrupted (${event.reason}); auto-retrying (${event.attempt}/${event.maxRetries})…`
        this.options.emitProgress(text)
      },
    })
    this.unregisterBackend = registerLLMBackendFor(candidate => this.backend.handles(candidate), this.backend)
  }

  dispose(): void {
    this.abort()
    this.unregisterBackend()
    void this.projectStoresCache?.stores.flush?.().catch(() => {})
  }

  recordLatestRun(report: any): void {
    if (!report || typeof report.taskId !== 'string' || typeof report.inputSha256 !== 'string') return
    if (report.command?.cancelled === true) return
    const exitCode: number | null = report.command?.exitCode ?? null
    if (exitCode !== null && ![0, 1, 2, 3].includes(exitCode)) return
    this.latestRunSummary = {
      taskId: report.taskId,
      exitCode,
      inputSha256: report.inputSha256,
      projectPath: this.options.workspace.store.path ? resolve(this.options.workspace.store.path) : null,
      ...(typeof report.activeConfiguration === 'string' ? { activeConfiguration: report.activeConfiguration } : {}),
    }
  }

  private activeProjectLatestRun() {
    if (!this.latestRunSummary) return null
    const store = this.options.workspace.store
    if (!store.loaded || !store.path) return null
    if (this.latestRunSummary.projectPath) {
      const activeResolved = resolve(store.path)
      const runResolved = resolve(this.latestRunSummary.projectPath)
      const samePath = process.platform === 'win32'
        ? activeResolved.toLowerCase() === runResolved.toLowerCase()
        : activeResolved === runResolved
      if (!samePath) return null
    }
    return this.latestRunSummary
  }

  private async refreshCachedEnvId(): Promise<void> {
    try {
      const env = await this.options.workspace.engine.activeEnvironment()
      this.cachedEnvId = env.envId || 'default'
    } catch {
      this.cachedEnvId = 'uninitialized'
    }
  }

  async onExternalProjectSwitch(): Promise<void> {
    if (!this.activeProjectLatestRun()) {
      this.latestRunSummary = null
    }
    if (this.hasActiveExecution()) return
    if (await this.workbenchHasUnfinishedRun()) {
      await this.workbenchStores.createNewSession()
    }
  }

  private async workbenchHasUnfinishedRun(): Promise<boolean> {
    const wbSessionId = this.workbenchStores.getActiveSessionId()
    const snap = await this.workbenchStores.sessionStore.load(wbSessionId)
    const entries = snap?.entries ?? []
    const headStartIdx = entries.findLastIndex(e => e.kind === 'run_started')
    if (headStartIdx < 0) return false
    const headStart = entries[headStartIdx]
    const headRunId = headStart?.kind === 'run_started' ? headStart.runId : null
    if (!headRunId) return false
    const headEntries = entries.slice(headStartIdx)
    return !headEntries.some(e => (e.kind === 'run_completed' || e.kind === 'run_failed') && e.runId === headRunId)
  }

  private async migrateFinishedWorkbenchSessionIfLoaded(
    stores: ManagedAgentWorkspaceStores,
    wbSessionId: string,
  ): Promise<string | null> {
    if (stores.scopeMode !== 'workbench') return null
    const store = this.options.workspace.store
    if (!store.loaded || !store.path) return null
    const snap = await stores.sessionStore.load(wbSessionId)
    if (!snap || snap.entries.length === 0) return null
    const headStartIdx = snap.entries.findLastIndex(e => e.kind === 'run_started')
    if (headStartIdx >= 0) {
      const headStart = snap.entries[headStartIdx]
      const headRunId = headStart?.kind === 'run_started' ? headStart.runId : null
      if (headRunId) {
        const isTerminal = snap.entries
          .slice(headStartIdx)
          .some(e => (e.kind === 'run_completed' || e.kind === 'run_failed') && e.runId === headRunId)
        if (!isTerminal) return null
      }
    }

    const targetStores = this.projectStoresCache && this.projectStoresCache.path === store.path
      ? this.projectStoresCache.stores
      : await openProjectAgentStores(store.path, () => this.providerStore.activeSecret())
    this.projectStoresCache = { path: store.path, stores: targetStores }

    let targetSessionId = targetStores.getActiveSessionId()
    const existingTarget = await targetStores.sessionStore.load(targetSessionId)
    if (existingTarget && existingTarget.entries.length > 0) {
      targetSessionId = await targetStores.createNewSession()
    }

    const directArtifacts = await stores.artifactStore.list(wbSessionId)
    const priorLineageArt = directArtifacts.find(a => a.artifactId === sessionLineageArtifactId(wbSessionId))
    const priorLineage = parsePersistedSessionLineage(priorLineageArt?.value)
    const artifacts: typeof directArtifacts = []
    const seenArtifactIds = new Set<string>()
    for (const art of directArtifacts) {
      if (art.artifactId === sessionLineageArtifactId(wbSessionId)) continue
      if (seenArtifactIds.has(art.artifactId)) continue
      seenArtifactIds.add(art.artifactId)
      artifacts.push(art)
    }
    if (priorLineage) {
      for (const ancId of priorLineage.ancestorSessionIds) {
        const ancArts = await stores.artifactStore.list(ancId).catch(() => [])
        for (const art of ancArts) {
          if (art.artifactId.startsWith('lineage_') && parsePersistedSessionLineage(art.value)) continue
          if (seenArtifactIds.has(art.artifactId)) continue
          seenArtifactIds.add(art.artifactId)
          artifacts.push(art)
        }
      }
      if (priorLineage.compactedHistory.length > 0 || priorLineage.compactionCount > 0 || priorLineage.latestSummary) {
        const migratedLineage: PersistedSessionLineage = {
          schema: SESSION_LINEAGE_SCHEMA,
          version: 1,
          ancestorSessionIds: [],
          compactedHistory: priorLineage.compactedHistory,
          compactionCount: priorLineage.compactionCount,
          ...(priorLineage.latestSummary ? { latestSummary: priorLineage.latestSummary } : {}),
        }
        artifacts.push({
          artifactId: sessionLineageArtifactId(targetSessionId),
          sessionId: targetSessionId,
          contentType: 'application/json',
          value: migratedLineage as unknown as import('rimeagent').JsonValue,
        })
      }
    }
    const checkpoints = await stores.sessionStore.listCheckpoints(wbSessionId)
    const runIds = [
      ...new Set(
        snap.entries
          .filter((e): e is Extract<AgentSessionEntry, { kind: 'run_started' }> => e.kind === 'run_started')
          .map(e => e.runId),
      ),
    ]
    const ledgerRecords = []
    for (const rId of runIds) {
      ledgerRecords.push(...(await stores.ledger.query(rId)))
    }
    if (targetStores.importSessionBatch) {
      await targetStores.importSessionBatch(targetSessionId, {
        entries: snap.entries,
        checkpoints,
        ledgerRecords,
        artifacts,
      })
    } else {
      for (const art of artifacts) {
        await targetStores.artifactStore.put({ ...art, sessionId: targetSessionId })
      }
      for (const entry of snap.entries) {
        await targetStores.sessionStore.append(targetSessionId, entry)
      }
      for (const cp of checkpoints) {
        await targetStores.sessionStore.saveCheckpoint({ ...cp, sessionId: targetSessionId })
      }
      for (const rec of ledgerRecords) {
        await targetStores.ledger.append(rec)
      }
    }
    await this.workbenchStores.createNewSession()
    return targetSessionId
  }

  private async activeStores(): Promise<ManagedAgentWorkspaceStores> {
    const store = this.options.workspace.store
    if (!store.loaded || !store.path) {
      return this.workbenchStores
    }
    if (await this.workbenchHasUnfinishedRun()) {
      return this.workbenchStores
    }
    if (this.projectStoresCache && this.projectStoresCache.path === store.path) {
      return this.projectStoresCache.stores
    }
    const opened = await openProjectAgentStores(store.path, () => this.providerStore.activeSecret())
    this.projectStoresCache = { path: store.path, stores: opened }
    return opened
  }

  private currentBytesSha256(): string | null {
    const store = this.options.workspace.store
    if (!store.loaded) return null
    return createHash('sha256').update(store.bytes()).digest('hex')
  }

  private currentBindingSync(stores: ManagedAgentWorkspaceStores): ExternalStateBinding | undefined {
    const store = this.options.workspace.store
    if (!store.loaded || stores.scopeMode !== 'project' || !stores.scopeId) return undefined
    if (stores.projectPath && store.path && resolve(stores.projectPath) !== resolve(store.path)) return undefined
    const sha = this.currentBytesSha256()
    if (!sha) return undefined
    return {
      scopeId: stores.scopeId,
      version: `${sha}@${this.cachedEnvId}`,
    }
  }

  private buildAuthoritativePromptText(): string {
    const store = this.options.workspace.store
    const locale = this.options.getLocale()
    let activeProject: AgentWorkbenchContext['activeProject'] = null
    let currentSha: string | null = null
    if (store.loaded) {
      const snap = store.snapshot()
      currentSha = this.currentBytesSha256()
      let doc: any = null
      try { doc = JSON.parse(snap.text) } catch { doc = null }
      activeProject = {
        sessionId: snap.sessionId,
        name: snap.name,
        schemaVersion: String(doc?.project_schema_version ?? doc?.schema_version ?? '2.0'),
        componentCount: Array.isArray(doc?.components) ? doc.components.length : 0,
        modelCount: Array.isArray(doc?.optical_models) ? doc.optical_models.length : 0,
        observationCount: Array.isArray(doc?.observations) ? doc.observations.length : 0,
        configurations: Array.isArray(doc?.configurations) ? doc.configurations.map((c: any) => String(c?.configuration_id ?? '')).filter(Boolean) : [],
        selectedEntityId: this.uiContext.selectedEntityId,
      }
    }
    const scopedLatestRun = this.activeProjectLatestRun()
    const baseText = buildAgentPromptBrief({
      activeProject,
      latestRun: scopedLatestRun,
      pinnedResource: this.uiContext.pinnedResource,
      brief: this.uiContext.brief,
    }, locale)

    if (currentSha && scopedLatestRun) {
      const fresh = scopedLatestRun.inputSha256 === currentSha
      const freshnessNote = locale === 'zh-CN'
        ? `- 计算结果新鲜度：${fresh ? 'CURRENT（与当前项目字节 SHA-256 完全匹配）' : 'STALE/已过期（项目已被修改，请先重新运行 run_simulation 再评估像质）'}`
        : `- Calculation Freshness: ${fresh ? 'CURRENT (matches active project bytes SHA-256)' : 'STALE (project changed since run; invoke run_simulation before evaluating metrics)'}`
      return `${baseText}\n${freshnessNote}`
    }
    return baseText
  }

  private getHostSnapshotSync(stores: ManagedAgentWorkspaceStores): HostSnapshot {
    const binding = this.currentBindingSync(stores)
    return {
      authoritativeContext: {
        text: this.buildAuthoritativePromptText(),
        producedBy: 'host',
      },
      ...(binding ? { externalStateBinding: binding } : {}),
    }
  }

  private computeContextConfig(llmConfig: Parameters<typeof createAgentRuntime>[0]['llmConfig']) {
    const contextTokens = llmConfig.contextLength ?? DEFAULT_AGENT_CONTEXT_TOKENS
    const maxOutputTokens = llmConfig.maxOutputTokens ?? DEFAULT_AGENT_MAX_OUTPUT_TOKENS
    const reserveOutputTokens = Math.min(maxOutputTokens, Math.max(1024, Math.floor(contextTokens / 4)))
    const maxToolResultTokens = Math.min(16_384, Math.max(4_096, Math.floor(contextTokens * 0.02)))
    return {
      contextTokens,
      reserveOutputTokens,
      compactTriggerRatio: 0.8,
      maxToolResultTokens,
    }
  }

  private createRuntimeInstance(
    stores: ManagedAgentWorkspaceStores,
    sessionId: string,
    llmConfig: Parameters<typeof createAgentRuntime>[0]['llmConfig'],
    initialMessages?: readonly AgentMessage[],
    carriedSummary?: string,
  ): AgentRuntime {
    const toolHost = {
      workspace: this.options.workspace,
      operations: this.options.operations,
      interop: this.options.interop,
      optimization: this.options.optimization,
      tolerance: this.options.tolerance,
      engineering: this.options.engineering,
      designTree: this.options.designTree,
      sessionStore: stores.sessionStore,
      artifactStore: stores.artifactStore,
      sessionId,
      getBinding: () => this.currentBindingSync(stores),
      getSignal: () => this.activeRun?.controller.signal ?? this.runLifecycleAbortController?.signal,
      isAutoApproveEnabled: () => this.providerStore.isAutoApproveEnabled(),
      onRuntimePrepared: async () => { await this.refreshCachedEnvId() },
      onProgress: (text: string) => this.options.emitProgress(text),
      onProjectMutated: (result: ProjectResult) => {
        this.options.emitProjectChanged(result)
      },
      onCalculationCompleted: (report: unknown) => {
        this.recordLatestRun(report)
        this.options.emitPacket({ kind: 'calculation_completed', report })
      },
      onAnalysisCompleted: (analysis: unknown) => {
        this.options.emitPacket({ kind: 'analysis_completed', analysis })
      },
      onToleranceCompleted: (report: unknown) => {
        this.options.emitPacket({ kind: 'tolerance_completed', report })
      },
      onDfxCompleted: (report: unknown) => {
        this.options.emitPacket({ kind: 'dfx_completed', report })
      },
      onSweepCompleted: (report: unknown) => {
        this.options.emitPacket({ kind: 'sweep_completed', report })
      },
      promptNewProjectPath: this.options.promptNewProjectPath,
    }
    const tools = createOpticalTools(toolHost)
    const approval = createOpticalApprovalGate(toolHost)
    const locale = this.options.getLocale() === 'zh-CN' ? 'zh' : 'en'
    const contextConfig = this.computeContextConfig(llmConfig)
    const CORE_OVERFLOW_TOOLS = new Set([
      'inspect_project',
      'inspect_optical_model',
      'search_glass_catalog',
      'read_context_artifact',
      'run_simulation',
      'analyze_simulation',
      'edit_optical_model',
      'apply_native_project_design',
      'load_library_resource_to_workspace',
      'run_kit_optimization',
      'adopt_optimization_candidate',
      'export_design_deliverable',
    ])

    return createAgentRuntime({
      sessionId,
      llmConfig,
      expertRoleId: OPTICS_ROLE_ID,
      sessionStore: stores.sessionStore,
      artifactStore: stores.artifactStore,
      ledger: stores.ledger,
      tools,
      approval,
      ...(initialMessages && initialMessages.length > 0 ? { initialMessages: [...initialMessages] } : {}),
      ...(carriedSummary
        ? {
            customLayers: [
              {
                id: 'carried-compaction-summary',
                content: `Historical conversation summary carried from prior compacted session:\n${carriedSummary}`,
                priority: 26,
              },
            ],
          }
        : {}),
      executor: { parallelReadOnly: true },
      maxIterations: AGENT_MAX_ITERATIONS,
      locale,
      context: contextConfig,
      hooks: {
        getHostSnapshot: () => this.getHostSnapshotSync(stores),
        summarizeContext: input => summarizeCompactedContext(input),
        filterTools: availableTools =>
          availableTools
            .map(t => t.function.name)
            .filter(name => CORE_OVERFLOW_TOOLS.has(name)),
        buildErrorRecovery: failures => {
          const hints: string[] = []
          for (const f of failures) {
            if (/Cannot start the private runtime|Bundled uv is missing/i.test(f.errorMessage)) {
              hints.push('The private Python optical runtime (.runtime) is not initialized yet: call prepare_private_runtime so the user can approve one-click automatic setup in the chat dock, then retry your search or simulation.')
            } else if (/Configurations exist|configuration/i.test(f.errorMessage)) {
              hints.push('The project uses multi-configuration overrides: specify configurationId explicitly in edit_optical_model instead of base pose/model edits.')
            } else if (/COMPOUND|edit-all|scope/i.test(f.errorMessage)) {
              hints.push('Shared or COMPOUND child models require explicit scope="all" in edit_optical_model.')
            } else if (/GLASS_UNKNOWN/i.test(f.errorMessage)) {
              hints.push('Unknown glass names are strictly refused (never silently substituted): call search_glass_catalog to find a verified public catalog glass (e.g. N-BK7, S-FPL53) or use an explicit model glass "GLAS ___BLANK 1 0 <nd> <vd>".')
            } else if (/PRESCRIPTION_IMPORT_INVALID|EDGE_INVALID|SURFACE_INVALID/i.test(f.errorMessage)) {
              hints.push('In .zmx prescriptions, DIAM is clear semi-diameter (clear_radius_mm) and every curved surface must satisfy |1/CURV| >= the element max semi-diameter; alternatively load and scale a verified os-optics-lens record via load_library_resource_to_workspace(scaleFactor=...).')
            } else if (/Unknown task identity|Run this project|another project directory/i.test(f.errorMessage)) {
              hints.push('Call run_simulation first on the currently open project in this session and pass its returned taskId to analyze_simulation.')
            } else if (/Select a monitor/i.test(f.errorMessage)) {
              hints.push('Pass a valid observationId in monitor (from inspect_project observations[].observationId), and for wavefront/rays pass a valid path ID from describe/simulationResult.')
            } else if (/Invalid field|half-field angle < 90/i.test(f.errorMessage)) {
              hints.push('Upstream os-optics sensor-imaging and chromatic-aberration strictly require half-field angle_deg in [0, 90) deg (cannot trace >= 90 deg). Evaluate wide-angle/fisheye fields up to 89.5 deg, or use imaging/ray-fans with tilted source beams for >90 deg half-field angles. Also pass sensor.bulk_loss=false when evaluating placeholder/MODEL_* glasses without measured bulk-loss tables.')
            } else if (/STOP_UNKNOWN|STOP_REQUIRED/i.test(f.errorMessage)) {
              hints.push('For sensor-imaging / chromatic-aberration: omit `stop` whenever the project already declares a single APERTURE_STOP (Engine auto-detects it). If specifying `stop`, use one exact qualified train face ID from inspect_project (`apertureStopFaceIds` / `trainFaceIds`) or the error list—COMPOUND assemblies use `<instanceId>/<memberId>-<surfaceId>` (e.g. `LENS/STOP-stop`, `LENS/L1-S1`), while standalone components use `<instanceId>/<surfaceId>`.')
            } else if (/Only existing system aperture scalar fields are editable/i.test(f.errorMessage)) {
              hints.push('edit_optical_model(kind="aperture") only edits scalar fields already declared in project.system_aperture. If the project has no system_aperture (or lacks that field), either declare/update system_aperture via apply_native_project_design(projectJson=...) or edit the APERTURE_STOP component opening instead.')
            } else if (/Invalid model intent fields|Unsupported surface field|Select an existing material and gap/i.test(f.errorMessage)) {
              hints.push('edit_optical_model requires exact ModelEdit keys inside "edit" with decimal string values: surface={kind,instanceId,modelId,surfaceId,field:"radius_mm"|"vertex_z_mm"|"clear_radius_mm"|"conic",value,scope}, asphere={kind,instanceId,modelId,surfaceId,coefficients,scope:"all"}, medium={kind,instanceId,modelId,gap:<0-based int>,materialId,scope}, componentPose={kind,instanceId,field,value}, source={kind,instanceId,field,value}, observation={kind,observationId,field,value}, aperture={kind,field,value}, catalog={kind,instanceId}. Note: edit_optical_model(kind="medium") only selects "AIR" or an already-declared material_id in model_materials; to introduce new catalog glasses (e.g. N-BK7, N-SF11) or replace placeholder glasses across lenses, use apply_native_project_design (projectJson / zmxPrescription / kitEdits).')
            } else if (/resource identities changed/i.test(f.errorMessage)) {
              hints.push('This Save-As project has a locked .resources.json manifest: preserve declared FILE resource references when editing in place, or open/save a new standalone project destination.')
            }
          }
          return hints.length ? `Recovery hints:\n- ${hints.join('\n- ')}` : ''
        },
      },
    })
  }

  private async projectEntriesToView(
    stores: ManagedAgentWorkspaceStores,
    sessionId: string,
    entries: readonly AgentSessionEntry[],
    provider: AgentProviderView,
  ): Promise<AgentSessionView> {
    const items: AgentChatItem[] = []
    const toolNames = new Map<string, string>()

    for (const entry of entries) {
      if (entry.kind === 'user_message') {
        items.push({ kind: 'user', id: entry.id, ts: entry.ts, content: entry.content })
      } else if (entry.kind === 'assistant_message') {
        const calls = entry.toolCalls?.map(tc => {
          toolNames.set(tc.id, tc.function.name)
          return { id: tc.id, name: tc.function.name, arguments: tc.function.arguments }
        })
        if (entry.content.trim().length > 0 || (calls && calls.length > 0)) {
          items.push({
            kind: 'assistant',
            id: entry.id,
            ts: entry.ts,
            content: entry.content,
            ...(calls && calls.length > 0 ? { toolCalls: calls } : {}),
          })
        }
      } else if (entry.kind === 'tool_call') {
        toolNames.set(entry.toolCallId, entry.name)
      } else if (entry.kind === 'tool_result') {
        items.push({
          kind: 'tool_result',
          id: entry.id,
          ts: entry.ts,
          toolCallId: entry.toolCallId,
          toolName: toolNames.get(entry.toolCallId) ?? 'tool',
          success: entry.result.success,
          message: entry.result.message,
        })
      } else if (entry.kind === 'run_failed') {
        items.push({
          kind: 'system_note',
          id: entry.id,
          ts: entry.ts,
          tone: 'error',
          text: entry.error.message,
        })
      } else if (entry.kind === 'run_interrupted') {
        items.push({
          kind: 'system_note',
          id: entry.id,
          ts: entry.ts,
          tone: 'warning',
          text: `Run interrupted (${entry.cause}).`,
        })
      } else if (entry.kind === 'compaction') {
        let goalHint = ''
        try {
          const parsedSummary = JSON.parse(entry.summary) as Partial<ContextSummary>
          if (typeof parsedSummary.goal === 'string' && parsedSummary.goal.trim()) {
            goalHint = this.options.getLocale() === 'zh-CN'
              ? `（目标：${compactLine(parsedSummary.goal, 80)}）`
              : ` (goal: ${compactLine(parsedSummary.goal, 80)})`
          }
        } catch {
          // ignore malformed summary preview
        }
        items.push({
          kind: 'system_note',
          id: entry.id,
          ts: entry.ts,
          tone: 'info',
          text: this.options.getLocale() === 'zh-CN'
            ? `已自动压缩前 ${entry.compactedEntryIds.length} 条历史上下文并加载结构化摘要${goalHint}。`
            : `Compacted ${entry.compactedEntryIds.length} earlier history entries and loaded structured summary${goalHint}.`,
        })
      }
    }

    const headStartIdx = entries.findLastIndex(e => e.kind === 'run_started')
    const headStart = headStartIdx >= 0 ? entries[headStartIdx] : undefined
    const headRunId = headStart?.kind === 'run_started' ? headStart.runId : null
    const headEntries = headStartIdx >= 0 ? entries.slice(headStartIdx) : []
    const isTerminal = headRunId
      ? headEntries.some(e => (e.kind === 'run_completed' || e.kind === 'run_failed') && e.runId === headRunId)
      : true

    const currentBinding = this.currentBindingSync(stores)
    let state: AgentSessionView['state'] = 'idle'
    let pendingApproval: AgentPendingApproval | null = null
    let resumableRunId: string | null = null
    let staleBindingConflict = false

    if (this.activeRun && this.activeRun.sessionId === sessionId) {
      state = 'running'
    } else if (headRunId && !isTerminal) {
      staleBindingConflict = await this.computeStaleBindingForRun(stores, sessionId, headRunId, currentBinding)

      const lastAwaiting = headEntries.findLast(e => e.kind === 'run_awaiting_approval' && e.runId === headRunId)
      if (lastAwaiting && lastAwaiting.kind === 'run_awaiting_approval') {
        const resolved = headEntries.findLast(e => e.kind === 'approval_resolved' && e.toolCallId === lastAwaiting.toolCallId && e.runId === headRunId)
        if (!resolved) {
          state = 'awaiting_approval'
          const reqEntry = headEntries.findLast(e => e.kind === 'approval_requested' && e.toolCallId === lastAwaiting.toolCallId)
          const callObj = headEntries
            .flatMap(e => (e.kind === 'assistant_message' ? e.toolCalls ?? [] : []))
            .find(c => c.id === lastAwaiting.toolCallId)
          let proposal: AgentProposalPayload | undefined
          if (reqEntry && reqEntry.kind === 'approval_requested' && reqEntry.artifactId) {
            const art = await stores.artifactStore.get(reqEntry.artifactId)
            if (art && art.value && typeof art.value === 'object' && !Array.isArray(art.value)) {
              proposal = art.value as unknown as AgentProposalPayload
            }
          }
          if (reqEntry && reqEntry.kind === 'approval_requested') {
            const reqBinding = reqEntry.externalStateBinding
            if (reqBinding?.scopeId !== currentBinding?.scopeId || reqBinding?.version !== currentBinding?.version) {
              staleBindingConflict = true
            }
          }
          pendingApproval = {
            runId: headRunId,
            toolCallId: lastAwaiting.toolCallId,
            toolName: callObj?.function.name ?? toolNames.get(lastAwaiting.toolCallId) ?? 'tool',
            argumentsJson: callObj?.function.arguments ?? '{}',
            reason: reqEntry && reqEntry.kind === 'approval_requested' ? reqEntry.reason : 'Approval required before modifying project.',
            ...(reqEntry && reqEntry.kind === 'approval_requested' && reqEntry.proposalDigest ? { proposalDigest: reqEntry.proposalDigest } : {}),
            ...(proposal ? { proposal } : {}),
          }
        } else {
          state = 'interrupted'
          if (!staleBindingConflict) resumableRunId = headRunId
        }
      } else {
        state = 'interrupted'
        if (!staleBindingConflict) resumableRunId = headRunId
      }
    } else if (entries.length > 0) {
      state = 'settled'
      if (headRunId) {
        const failedEntry = headEntries.findLast(e => e.kind === 'run_failed' && e.runId === headRunId)
        const completedEntry = headEntries.findLast(e => e.kind === 'run_completed' && e.runId === headRunId)
        if (failedEntry && failedEntry.kind === 'run_failed' && isRetryableTransportError(failedEntry.error)) {
          staleBindingConflict = await this.computeStaleBindingForRun(stores, sessionId, headRunId, currentBinding)
          if (!staleBindingConflict) resumableRunId = headRunId
        } else if (completedEntry && completedEntry.kind === 'run_completed') {
          if (completedEntry.reason === 'max_iterations') {
            staleBindingConflict = await this.computeStaleBindingForRun(stores, sessionId, headRunId, currentBinding)
            if (!staleBindingConflict) resumableRunId = headRunId
            items.push({
              kind: 'system_note',
              id: `note_max_iter_${completedEntry.id}`,
              ts: completedEntry.ts,
              tone: 'warning',
              text: this.options.getLocale() === 'zh-CN'
                ? `已达到单轮最大工具迭代上限（${completedEntry.iterations} 轮），设计流程尚未完结；可点击下方“继续运行”或发送指令继续。`
                : `Reached the per-run tool iteration limit (${completedEntry.iterations} iterations) before finishing; click "Resume" below or send a follow-up message to continue.`,
            })
          } else if (endedWithoutFinalSummary(entries, headRunId)) {
            staleBindingConflict = await this.computeStaleBindingForRun(stores, sessionId, headRunId, currentBinding)
            if (!staleBindingConflict) resumableRunId = headRunId
            items.push({
              kind: 'system_note',
              id: `note_incomplete_${completedEntry.id}`,
              ts: completedEntry.ts,
              tone: 'warning',
              text: this.options.getLocale() === 'zh-CN'
                ? '本轮工具执行结束后模型未返回最终结论或后续步骤，设计流程可能尚未完成。可点击下方“继续运行”或发送指令继续。'
                : 'The run ended after tool execution without a final summary or next step; the design workflow may be incomplete. Click "Resume" below or send a follow-up message to continue.',
            })
          }
        }
      }
    }

    const contextTokens = provider.contextTokens ?? DEFAULT_AGENT_CONTEXT_TOKENS
    const maxOutputTokens = provider.maxOutputTokens ?? DEFAULT_AGENT_MAX_OUTPUT_TOKENS
    const reserveOutputTokens = Math.min(maxOutputTokens, Math.max(1024, Math.floor(contextTokens / 4)))
    const inputTokens = Math.max(1, contextTokens - reserveOutputTokens)
    const triggerTokens = Math.floor(inputTokens * 0.8)
    const compactions = entries.filter(
      (e): e is Extract<AgentSessionEntry, { kind: 'compaction' }> => e.kind === 'compaction',
    )
    const lastCompaction = compactions.at(-1)
    const compactedIdSet = new Set(lastCompaction?.compactedEntryIds ?? [])
    let activeChars = lastCompaction ? lastCompaction.summary.length : 0
    for (const e of entries) {
      if (compactedIdSet.has(e.id)) continue
      if (e.kind === 'user_message') activeChars += e.content.length
      else if (e.kind === 'assistant_message') {
        activeChars += e.content.length
        if (e.toolCalls) activeChars += JSON.stringify(e.toolCalls).length
      } else if (e.kind === 'tool_result') {
        activeChars += Math.min(JSON.stringify(e.result).length, 65_536)
      }
    }
    const rawArtifacts = await stores.artifactStore.list(sessionId).catch(() => [])
    const lineageArt = rawArtifacts.find(a => a.artifactId === sessionLineageArtifactId(sessionId))
    const lineage = parsePersistedSessionLineage(lineageArt?.value)
    const visibleArtifactIds = new Set<string>()
    for (const a of rawArtifacts) {
      if (a.artifactId === sessionLineageArtifactId(sessionId) && parsePersistedSessionLineage(a.value)) continue
      visibleArtifactIds.add(a.artifactId)
    }
    if (lineage) {
      for (const ancId of lineage.ancestorSessionIds) {
        const ancArts = await stores.artifactStore.list(ancId).catch(() => [])
        for (const a of ancArts) {
          if (a.artifactId.startsWith('lineage_') && parsePersistedSessionLineage(a.value)) continue
          visibleArtifactIds.add(a.artifactId)
        }
      }
    }
    const contextStatus: AgentContextStatus = {
      contextTokens,
      reserveOutputTokens,
      triggerTokens,
      estimatedUsedTokens: Math.ceil(activeChars / 4),
      compactionCount: compactions.length + (lineage?.compactionCount ?? 0),
      compactedEntryCount: (lastCompaction ? lastCompaction.compactedEntryIds.length : 0) + (lineage?.compactedHistory.length ?? 0),
      artifactCount: visibleArtifactIds.size,
    }

    return {
      sessionId,
      sessions: stores.listSessions(),
      scopeMode: stores.scopeMode,
      projectName: stores.projectName,
      projectScopeId: stores.scopeId,
      projectVersion: currentBinding?.version ?? null,
      state,
      activeRunId: this.activeRun?.sessionId === sessionId ? this.activeRun.runId : null,
      resumableRunId,
      staleBindingConflict,
      pendingApproval,
      autoApprove: this.providerStore.isAutoApproveEnabled(),
      contextStatus,
      items,
      provider,
    }
  }

  async getState(): Promise<AgentSessionView> {
    await this.refreshCachedEnvId()
    const provider = await this.providerStore.getView()
    const stores = await this.activeStores()
    const sessionId = stores.getActiveSessionId()
    const snap = await stores.sessionStore.load(sessionId)
    return this.projectEntriesToView(stores, sessionId, snap?.entries ?? [], provider)
  }

  private hasActiveExecution(): boolean {
    return Boolean(this.activeRun || this.runLifecycleAbortController)
  }

  async setProvider(update: AgentProviderUpdate): Promise<AgentProviderView> {
    if (this.hasActiveExecution()) throw new Error('Stop the active Agent run before changing LLM provider settings.')
    return this.providerStore.update(update)
  }

  syncContext(context: AgentUiContextInput): void {
    this.uiContext = context
  }

  abort(): void {
    const wasActive = this.hasActiveExecution()
    if (this.runLifecycleAbortController && !this.runLifecycleAbortController.signal.aborted) {
      this.runLifecycleAbortController.abort('Stopped by user')
    }
    if (this.activeRun) {
      if (!this.activeRun.controller.signal.aborted) {
        this.activeRun.controller.abort('Stopped by user')
      }
      this.activeRun.runtime.abort('Stopped by user')
    }
    if (!wasActive) return
    if (typeof this.options.operations.cancelActive === 'function') {
      void this.options.operations.cancelActive().catch(() => {})
      return
    }
    const opId = this.options.operations.activeId()
    if (opId) {
      void this.options.operations.cancel(opId).catch(() => {})
    }
  }

  private async delayForRecovery(ms: number, controller: AbortController): Promise<void> {
    if (controller.signal.aborted) throw new Error('Stopped by user')
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer)
        reject(new Error('Stopped by user'))
      }
      const timer = setTimeout(() => {
        controller.signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      timer.unref?.()
      controller.signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  private async computeStaleBindingForRun(
    stores: ManagedAgentWorkspaceStores,
    sessionId: string,
    runId: string | null,
    fallbackBinding?: ExternalStateBinding,
  ): Promise<boolean> {
    const currentBinding = this.currentBindingSync(stores)
    if (!runId) {
      return !sameExternalBinding(fallbackBinding, currentBinding)
    }
    const checkpoints = await stores.sessionStore.listCheckpoints(sessionId)
    const latestRunCp = checkpoints.findLast(cp => cp.runId === runId)
    if (!latestRunCp) {
      return !sameExternalBinding(fallbackBinding, currentBinding)
    }
    let expected = latestRunCp.externalStateBinding
    const cpSeq = latestRunCp.seq ?? 0
    const runRecords = await stores.ledger.query(runId).catch(() => [])
    for (const rec of runRecords) {
      if (rec.seq <= cpSeq || rec.event.kind !== 'tool_exec') continue
      const change = rec.event.receipt?.stateChange
      if (change && sameExternalBinding(expected, change.before)) {
        expected = change.after
      }
    }
    return !sameExternalBinding(expected, currentBinding)
  }

  private async consumeStreamAttempt(
    stores: ManagedAgentWorkspaceStores,
    sessionId: string,
    runtime: AgentRuntime,
    generator: AsyncGenerator<AgentRuntimeEvent>,
    controller: AbortController,
  ): Promise<{ runId: string | null; failedError: unknown | null; completedReason: string | null; aborted: boolean }> {
    const active = { sessionId, runId: null as string | null, runtime, controller }
    this.activeRun = active
    const callNames = new Map<string, string>()
    let failedError: unknown | null = null
    let completedReason: string | null = null
    let hadToolCallsInTurn = false
    const provider = await this.providerStore.getView()
    const emitLiveStateSnapshot = async () => {
      try {
        const snap = await stores.sessionStore.load(sessionId)
        const view = await this.projectEntriesToView(stores, sessionId, snap?.entries ?? [], provider)
        this.options.emitPacket({ kind: 'state', view })
      } catch {
        // Non-fatal UI refresh failure must never abort the active run
      }
    }

    try {
      for await (const event of generator) {
        active.runId = event.runId
        const p: any = event.payload
        if (event.type === 'run_started' || event.type === 'run_resumed') {
          hadToolCallsInTurn = false
          this.options.emitPacket({
            kind: 'run_started',
            sessionId,
            runId: event.runId,
            resumed: event.type === 'run_resumed',
          })
          await emitLiveStateSnapshot()
        } else if (event.type === 'text_delta' && typeof p?.content === 'string') {
          this.options.emitPacket({
            kind: 'text_delta',
            sessionId,
            runId: event.runId,
            delta: p.content,
          })
        } else if (event.type === 'tool_calls_complete' && Array.isArray(p?.toolCalls)) {
          hadToolCallsInTurn = p.toolCalls.length > 0
          const calls = p.toolCalls.map((tc: any) => {
            callNames.set(String(tc.id), String(tc.function?.name ?? 'tool'))
            return {
              id: String(tc.id),
              name: String(tc.function?.name ?? 'tool'),
              arguments: String(tc.function?.arguments ?? '{}'),
            }
          })
          this.options.emitPacket({ kind: 'tool_calls', sessionId, runId: event.runId, calls })
        } else if (event.type === 'message_end') {
          // Only push an intermediate running state snapshot when this turn invokes tools;
          // for final text-only replies, keep streamingText seamlessly until the settled state arrives
          // so the UI never flashes a phantom "thinking..." box underneath the finished reply.
          const shouldEmitMidTurn = hadToolCallsInTurn
          hadToolCallsInTurn = false
          if (shouldEmitMidTurn) {
            await emitLiveStateSnapshot()
          }
        } else if (event.type === 'tool_result' && p?.toolCall && p?.result) {
          const tcId = String(p.toolCall.id)
          const name = String(p.toolCall.function?.name ?? callNames.get(tcId) ?? 'tool')
          this.options.emitPacket({
            kind: 'tool_result',
            sessionId,
            runId: event.runId,
            toolCallId: tcId,
            toolName: name,
            success: Boolean(p.result.success),
            message: String(p.result.message ?? ''),
          })
          await emitLiveStateSnapshot()
        } else if (event.type === 'compaction_completed') {
          const dropped = typeof p?.droppedEntries === 'number' ? p.droppedEntries : 0
          this.options.emitProgress(
            this.options.getLocale() === 'zh-CN'
              ? `上下文已达压缩阈值，已自动压缩 ${dropped} 条历史记录并加载摘要继续…`
              : `Context threshold reached; automatically compacted ${dropped} entries and loaded summary…`,
          )
          await emitLiveStateSnapshot()
        } else if (event.type === 'run_failed') {
          failedError = p?.error ?? new Error('Model request failed')
        } else if (event.type === 'run_completed') {
          completedReason = typeof p?.reason === 'string' ? p.reason : 'response'
        }
      }
    } finally {
      if (this.activeRun === active) this.activeRun = null
    }

    return { runId: active.runId, failedError, completedReason, aborted: controller.signal.aborted }
  }

  private async consumeStreamWithRecovery(
    stores: ManagedAgentWorkspaceStores,
    sessionId: string,
    runtime: AgentRuntime,
    generator: AsyncGenerator<AgentRuntimeEvent>,
    controller: AbortController,
    boundConfig: Parameters<typeof createAgentRuntime>[0]['llmConfig'],
  ): Promise<AgentSessionView> {
    let currentStores = stores
    let currentSessionId = sessionId
    let currentRuntime = runtime
    let currentGenerator = generator
    const currentController = controller
    let summaryContinuationAttempts = 0

    for (let recovery = 0; ; recovery++) {
      if (currentController.signal.aborted) break
      const bindingBefore = this.currentBindingSync(currentStores)
      const outcome = await this.consumeStreamAttempt(
        currentStores,
        currentSessionId,
        currentRuntime,
        currentGenerator,
        currentController,
      )

      if (
        outcome.failedError !== null &&
        !outcome.aborted &&
        !currentController.signal.aborted &&
        recovery < this.maxMidStreamRecoveries &&
        isRetryableTransportError(outcome.failedError)
      ) {
        const staleBinding = await this.computeStaleBindingForRun(
          currentStores,
          currentSessionId,
          outcome.runId,
          bindingBefore,
        )
        if (staleBinding || currentController.signal.aborted) {
          break
        }
        const errText = extractAgentErrorMessage(outcome.failedError, 'Connection closed')
        const waitMs = Math.min(8_000, this.midStreamRecoveryDelayMs * 2 ** recovery)
        this.options.emitProgress(
          this.options.getLocale() === 'zh-CN'
            ? `流式连接中断（${errText}），正在自动恢复并续接（${recovery + 1}/${this.maxMidStreamRecoveries}）…`
            : `Stream interrupted (${errText}); automatically recovering and continuing (${recovery + 1}/${this.maxMidStreamRecoveries})…`,
        )
        try {
          await this.delayForRecovery(waitMs, currentController)
        } catch {
          break
        }
        if (currentController.signal.aborted) {
          break
        }

        const rotated = await this.closeUnfinishedSessionAndRotate(
          currentStores,
          currentSessionId,
          undefined,
          currentController.signal,
        )
        if (!rotated || currentController.signal.aborted) {
          break
        }
        currentStores = rotated.targetStores
        currentSessionId = rotated.nextSessionId
        const seed = buildContinuationSeedFromEntries(rotated.priorEntries, this.options.getLocale(), {
          forResumeFallback: true,
        })
        if (currentController.signal.aborted) {
          break
        }
        currentRuntime = this.createRuntimeInstance(
          currentStores,
          currentSessionId,
          boundConfig,
          seed.initialMessages,
          seed.carriedSummary,
        )
        currentGenerator = currentRuntime.run(seed.continuationPrompt, currentController.signal)
        continue
      }

      if (
        outcome.failedError === null &&
        !outcome.aborted &&
        !currentController.signal.aborted &&
        outcome.completedReason === 'response' &&
        summaryContinuationAttempts < 1
      ) {
        const snap = await currentStores.sessionStore.load(currentSessionId)
        if (endedWithoutFinalSummary(snap?.entries ?? [], outcome.runId)) {
          const staleBinding = await this.computeStaleBindingForRun(
            currentStores,
            currentSessionId,
            outcome.runId,
            bindingBefore,
          )
          if (!staleBinding && !currentController.signal.aborted) {
            summaryContinuationAttempts++
            this.options.emitProgress(
              this.options.getLocale() === 'zh-CN'
                ? '工具调用结束后未收到阶段总结或后续步骤，正在自动续接…'
                : 'Tool calls finished without a final summary or next step; automatically continuing…',
            )
            const rotated = await this.closeUnfinishedSessionAndRotate(
              currentStores,
              currentSessionId,
              undefined,
              currentController.signal,
            )
            if (!rotated || currentController.signal.aborted) {
              break
            }
            currentStores = rotated.targetStores
            currentSessionId = rotated.nextSessionId
            const seed = buildContinuationSeedFromEntries(rotated.priorEntries, this.options.getLocale(), {
              forResumeFallback: true,
            })
            if (currentController.signal.aborted) {
              break
            }
            const nudgePrompt = this.options.getLocale() === 'zh-CN'
              ? '上一轮工具调用已完成，但尚未输出交付结论或继续推进。请立即继续完成设计直至交付；若已达成目标请给出基于最新实测指标的完整设计总结与达标判定，若确认在现有约束下无法实现请明确指出冲突原因并给出可量化的条件修改建议以达到可行设计。'
              : 'The previous tool calls finished without delivering a conclusion or continuing the workflow. Continue executing until the design is complete; if complete, deliver a full summary with measured metrics and pass/fail verdicts, or if the constraints are infeasible, explain which requirements conflict and give quantified condition modifications to reach a feasible design.'
            currentRuntime = this.createRuntimeInstance(
              currentStores,
              currentSessionId,
              boundConfig,
              seed.initialMessages,
              seed.carriedSummary,
            )
            currentGenerator = currentRuntime.run(nudgePrompt, currentController.signal)
            continue
          }
        }
      }
      break
    }

    await currentStores.flush?.(currentSessionId).catch(() => {})
    await this.migrateFinishedWorkbenchSessionIfLoaded(currentStores, currentSessionId).catch(() => {})
    const finalView = await this.getState()
    this.options.emitPacket({ kind: 'state', view: finalView })
    return finalView
  }

  private async closeUnfinishedSessionAndRotate(
    stores: ManagedAgentWorkspaceStores,
    sessionId: string,
    reasonError?: unknown,
    signal?: AbortSignal,
  ): Promise<{ targetStores: ManagedAgentWorkspaceStores; nextSessionId: string; priorEntries: AgentSessionEntry[] } | null> {
    if (signal?.aborted) return null
    await stores.flush?.(sessionId).catch(() => {})
    const snap = await stores.sessionStore.load(sessionId)
    if (signal?.aborted) return null
    const priorEntries = [...(snap?.entries ?? [])]
    const headStartIdx = priorEntries.findLastIndex(e => e.kind === 'run_started')
    const headStart = headStartIdx >= 0 ? priorEntries[headStartIdx] : undefined
    const headRunId = headStart?.kind === 'run_started' ? headStart.runId : null
    if (headRunId) {
      const alreadyTerminal = priorEntries
        .slice(headStartIdx)
        .some(e => (e.kind === 'run_completed' || e.kind === 'run_failed') && e.runId === headRunId)
      if (!alreadyTerminal && reasonError !== undefined) {
        await stores.sessionStore.append(sessionId, {
          id: `fail_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
          ts: Date.now(),
          kind: 'run_failed',
          runId: headRunId,
          error: normalizeError(reasonError),
        }).catch(() => {})
      }
    }

    if (signal?.aborted) return null
    const priorLineageArt = await stores.artifactStore.get(sessionLineageArtifactId(sessionId)).catch(() => null)
    const priorLineage = priorLineageArt && priorLineageArt.sessionId === sessionId
      ? parsePersistedSessionLineage(priorLineageArt.value)
      : null
    const priorCompactions = priorEntries.filter(
      (e): e is Extract<AgentSessionEntry, { kind: 'compaction' }> => e.kind === 'compaction',
    )
    const lastPriorCompaction = priorCompactions.at(-1)
    const compactedIdSet = new Set(lastPriorCompaction?.compactedEntryIds ?? [])
    const mergedCompacted: CompactedHistoryRecord[] = []
    const seenCompactedIds = new Set<string>()
    for (const item of priorLineage?.compactedHistory ?? []) {
      if (!seenCompactedIds.has(item.id)) {
        seenCompactedIds.add(item.id)
        mergedCompacted.push(item)
      }
    }
    for (const e of priorEntries) {
      if (
        compactedIdSet.has(e.id) &&
        (e.kind === 'user_message' || e.kind === 'assistant_message' || e.kind === 'tool_result') &&
        !seenCompactedIds.has(e.id)
      ) {
        seenCompactedIds.add(e.id)
        mergedCompacted.push(summarizeCompactedEntryForLineage(e))
      }
    }

    const migratedSessionId = await this.migrateFinishedWorkbenchSessionIfLoaded(stores, sessionId).catch(() => null)
    if (signal?.aborted) return null
    const targetStores = await this.activeStores()
    if (signal?.aborted) return null
    const nextSessionId = await targetStores.createNewSession()
    if (signal?.aborted) return null

    // Preserve bounded read access to offloaded artifacts & compacted history across rotated sessions.
    const ancestorSessionIds: string[] = []
    if (stores === targetStores) {
      ancestorSessionIds.push(sessionId, ...(priorLineage?.ancestorSessionIds ?? []))
    } else if (migratedSessionId) {
      ancestorSessionIds.push(migratedSessionId)
    } else {
      // Cross-store rotation without prior migration: copy visible artifacts directly into targetStores.
      const toCopySessions = [sessionId, ...(priorLineage?.ancestorSessionIds ?? [])]
      const copiedIds = new Set<string>()
      for (const sid of toCopySessions) {
        const list = await stores.artifactStore.list(sid).catch(() => [])
        for (const art of list) {
          if (art.artifactId.startsWith('lineage_') && parsePersistedSessionLineage(art.value)) continue
          if (copiedIds.has(art.artifactId)) continue
          copiedIds.add(art.artifactId)
          const existing = await targetStores.artifactStore.get(art.artifactId).catch(() => null)
          if (!existing) {
            await targetStores.artifactStore.put({ ...art, sessionId: nextSessionId }).catch(() => {})
          }
        }
      }
    }
    const dedupAncestors = ancestorSessionIds
      .filter((id, idx, arr) => id !== nextSessionId && arr.indexOf(id) === idx)
      .slice(0, 16)
    const totalCompactionCount = (priorLineage?.compactionCount ?? 0) + priorCompactions.length
    const carriedLatestSummary = lastPriorCompaction?.summary ?? priorLineage?.latestSummary
    if (dedupAncestors.length > 0 || mergedCompacted.length > 0 || totalCompactionCount > 0 || carriedLatestSummary) {
      const nextLineage: PersistedSessionLineage = {
        schema: SESSION_LINEAGE_SCHEMA,
        version: 1,
        ancestorSessionIds: dedupAncestors,
        compactedHistory: mergedCompacted.slice(-500),
        compactionCount: totalCompactionCount,
        ...(carriedLatestSummary ? { latestSummary: carriedLatestSummary } : {}),
      }
      await targetStores.artifactStore.put({
        artifactId: sessionLineageArtifactId(nextSessionId),
        sessionId: nextSessionId,
        contentType: 'application/json',
        value: nextLineage as unknown as import('rimeagent').JsonValue,
      }).catch(() => {})
    }

    this.backend.rememberToolCallIds(await targetStores.knownToolCallIds())
    if (signal?.aborted) return null
    return { targetStores, nextSessionId, priorEntries }
  }

  async handle(request: AgentRequest): Promise<unknown> {
    if (request.kind === 'getState') {
      return this.getState()
    }
    if (request.kind === 'syncContext') {
      this.syncContext(request.context)
      return { synced: true }
    }
    if (request.kind === 'abort') {
      const wasActive = this.hasActiveExecution()
      this.abort()
      if (!wasActive) {
        const view = await this.getState()
        this.options.emitPacket({ kind: 'state', view })
        return { aborted: true, view }
      }
      return { aborted: true }
    }
    if (request.kind === 'setProvider') {
      const provider = await this.setProvider(request.config)
      const view = await this.getState()
      this.options.emitPacket({ kind: 'state', view })
      return provider
    }
    if (request.kind === 'setAutoApprove') {
      if (this.hasActiveExecution()) throw new Error('Stop the active Agent run before changing approval mode.')
      await this.providerStore.setAutoApprove(request.autoApprove)
      const view = await this.getState()
      this.options.emitPacket({ kind: 'state', view })
      return view
    }
    if (request.kind === 'newSession') {
      if (this.hasActiveExecution()) throw new Error('Stop the active Agent run before starting a new session.')
      const stores = await this.activeStores()
      await stores.createNewSession()
      const view = await this.getState()
      this.options.emitPacket({ kind: 'state', view })
      return view
    }
    if (request.kind === 'selectSession') {
      if (this.hasActiveExecution()) throw new Error('Stop the active Agent run before switching sessions.')
      const stores = await this.activeStores()
      await stores.selectSession(request.sessionId)
      const view = await this.getState()
      this.options.emitPacket({ kind: 'state', view })
      return view
    }
    if (request.kind === 'compact') {
      if (this.hasActiveExecution()) throw new Error('Stop the active Agent run before compacting context.')
      await this.refreshCachedEnvId()
      const stores = await this.activeStores()
      const sessionId = stores.getActiveSessionId()
      const provider = await this.providerStore.getView()
      const llmConfig = {
        baseUrl: provider.baseUrl,
        apiKey: '',
        model: provider.model,
        provider: (provider.provider === 'anthropic' ? 'anthropic' : 'openai') as 'anthropic' | 'openai',
        directMode: true,
        contextLength: provider.contextTokens ?? DEFAULT_AGENT_CONTEXT_TOKENS,
        maxOutputTokens: provider.maxOutputTokens ?? DEFAULT_AGENT_MAX_OUTPUT_TOKENS,
      }
      const contextConfig = this.computeContextConfig(llmConfig)
      const manager = createContextManager({
        sessionId,
        sessionStore: stores.sessionStore,
        artifactStore: stores.artifactStore,
        config: contextConfig,
        summarize: input => summarizeCompactedContext(input),
      })
      const tools = createOpticalTools({
        workspace: this.options.workspace,
        operations: this.options.operations,
        interop: this.options.interop,
        optimization: this.options.optimization,
        tolerance: this.options.tolerance,
        engineering: this.options.engineering,
        designTree: this.options.designTree,
        sessionStore: stores.sessionStore,
        artifactStore: stores.artifactStore,
        sessionId,
        getBinding: () => this.currentBindingSync(stores),
        onProgress: text => this.options.emitProgress(text),
        onProjectMutated: () => {},
        onCalculationCompleted: () => {},
      }).map(agentToolToDefinition)
      const facts = this.getHostSnapshotSync(stores).authoritativeContext
      const projection = await manager.project({
        llmConfig,
        systemPrompt: '',
        tools,
        ...(facts ? { authoritativeContext: facts } : {}),
        forceCompact: true,
      })
      if (projection.compacted && projection.compaction) {
        this.options.emitProgress(
          this.options.getLocale() === 'zh-CN'
            ? `已手动压缩 ${projection.compaction.droppedEntries} 条历史上下文并加载摘要。`
            : `Compacted ${projection.compaction.droppedEntries} earlier history entries and loaded summary.`,
        )
      }
      const view = await this.getState()
      this.options.emitPacket({ kind: 'state', view })
      return view
    }

    if (request.context) this.syncContext(request.context)
    if (this.hasActiveExecution()) throw new Error('An Agent run is already in progress.')
    if (!this.options.acquireBusy()) {
      const busyErr = Object.assign(new Error('Another workbench operation is in progress.'), { code: 'BUSY' as const })
      throw busyErr
    }

    const lifecycleController = new AbortController()
    this.runLifecycleAbortController = lifecycleController
    let emittedFinalState = false
    const emitFinalView = (view: AgentSessionView): AgentSessionView => {
      emittedFinalState = true
      this.options.emitPacket({ kind: 'state', view })
      return view
    }
    try {
      await this.refreshCachedEnvId()
      let stores = await this.activeStores()
      let sessionId = stores.getActiveSessionId()
      this.backend.rememberToolCallIds(await stores.knownToolCallIds())
      const currentView = await this.getState()

      if (lifecycleController.signal.aborted) {
        return emitFinalView(currentView)
      }

      if (request.kind === 'send') {
        if (currentView.state === 'awaiting_approval' && !currentView.staleBindingConflict) {
          throw new Error('Resolve (approve or deny) the pending proposal card above before sending a new message, or start a new session.')
        }
        let initialMessages: AgentMessage[] | undefined
        let carriedSummary: string | undefined
        // If the previous head run in this session was interrupted or invalidated by manual project edits,
        // preserve its immutable ledger/history and transparently rotate to a clean session seeded with completed context.
        if (currentView.state === 'interrupted' || (currentView.state === 'awaiting_approval' && currentView.staleBindingConflict)) {
          const rotated = await this.closeUnfinishedSessionAndRotate(
            stores,
            sessionId,
            new Error('Interrupted run superseded by follow-up user prompt'),
            lifecycleController.signal,
          )
          if (!rotated || lifecycleController.signal.aborted) {
            return emitFinalView(await this.getState())
          }
          stores = rotated.targetStores
          sessionId = rotated.nextSessionId
          const seed = buildContinuationSeedFromEntries(rotated.priorEntries, this.options.getLocale(), {
            forResumeFallback: false,
          })
          initialMessages = seed.initialMessages
          carriedSummary = seed.carriedSummary
        }
        const { kind, llmConfig } = await this.providerStore.resolveRuntimeLLMConfig()
        if (lifecycleController.signal.aborted) {
          return emitFinalView(await this.getState())
        }
        const boundConfig = this.backend.bindKind(llmConfig, kind)
        const runtime = this.createRuntimeInstance(stores, sessionId, boundConfig, initialMessages, carriedSummary)
        const finalView = await this.consumeStreamWithRecovery(
          stores,
          sessionId,
          runtime,
          runtime.run(request.message, lifecycleController.signal),
          lifecycleController,
          boundConfig,
        )
        emittedFinalState = true
        return finalView
      }

      if (request.kind === 'resume') {
        if (currentView.staleBindingConflict) {
          throw new Error(
            this.options.getLocale() === 'zh-CN'
              ? '当前项目在中断后已被外部修改，快照不一致；请直接发送新消息基于最新项目状态继续。'
              : 'The active project changed after the run was interrupted; send a new message to continue from the current project state.',
          )
        }
        const { kind, llmConfig } = await this.providerStore.resolveRuntimeLLMConfig()
        if (lifecycleController.signal.aborted) {
          return emitFinalView(await this.getState())
        }
        const boundConfig = this.backend.bindKind(llmConfig, kind)
        const bindingBeforeResume = this.currentBindingSync(stores)
        const runtime = this.createRuntimeInstance(stores, sessionId, boundConfig)
        try {
          const finalView = await this.consumeStreamWithRecovery(
            stores,
            sessionId,
            runtime,
            runtime.resume(request.runId, lifecycleController.signal),
            lifecycleController,
            boundConfig,
          )
          emittedFinalState = true
          return finalView
        } catch (err) {
          const bindingAfterFailure = this.currentBindingSync(stores)
          if (
            !lifecycleController.signal.aborted &&
            sameExternalBinding(bindingBeforeResume, bindingAfterFailure) &&
            isRecoverableReplayRejection(err)
          ) {
            const rotated = await this.closeUnfinishedSessionAndRotate(stores, sessionId, err, lifecycleController.signal)
            if (!rotated || lifecycleController.signal.aborted) {
              return emitFinalView(await this.getState())
            }
            stores = rotated.targetStores
            sessionId = rotated.nextSessionId
            const seed = buildContinuationSeedFromEntries(rotated.priorEntries, this.options.getLocale(), {
              forResumeFallback: true,
            })
            if (lifecycleController.signal.aborted) {
              return emitFinalView(await this.getState())
            }
            const followupRuntime = this.createRuntimeInstance(
              stores,
              sessionId,
              boundConfig,
              seed.initialMessages,
              seed.carriedSummary,
            )
            const finalView = await this.consumeStreamWithRecovery(
              stores,
              sessionId,
              followupRuntime,
              followupRuntime.run(seed.continuationPrompt, lifecycleController.signal),
              lifecycleController,
              boundConfig,
            )
            emittedFinalState = true
            return finalView
          }
          throw err
        }
      }

      if (request.kind === 'resolveApproval') {
        if (!currentView.pendingApproval) {
          throw new Error('No pending tool approval was found in the active session.')
        }
        const { kind, llmConfig } = await this.providerStore.resolveRuntimeLLMConfig()
        if (lifecycleController.signal.aborted) {
          return emitFinalView(await this.getState())
        }
        const boundConfig = this.backend.bindKind(llmConfig, kind)
        const runtime = this.createRuntimeInstance(stores, sessionId, boundConfig)
        await runtime.resolveApproval(request.toolCallId, request.decision, request.note)
        if (lifecycleController.signal.aborted) {
          return emitFinalView(await this.getState())
        }
        const finalView = await this.consumeStreamWithRecovery(
          stores,
          sessionId,
          runtime,
          runtime.resume(currentView.pendingApproval.runId, lifecycleController.signal),
          lifecycleController,
          boundConfig,
        )
        emittedFinalState = true
        return finalView
      }

      throw new Error('Unsupported Agent action.')
    } finally {
      if (this.runLifecycleAbortController === lifecycleController) {
        this.runLifecycleAbortController = null
      }
      this.options.releaseBusy()
      if (!emittedFinalState) {
        try {
          const settledView = await this.getState()
          this.options.emitPacket({ kind: 'state', view: settledView })
        } catch {
          // Best-effort UI unlock; renderer also reconciles on error.
        }
      }
    }
  }
}
