import type { Locale } from '../shared/i18n'

const dictionary = {
  'menu.file': ['文件', 'File'], 'menu.edit': ['编辑', 'Edit'], 'menu.view': ['视图', 'View'], 'menu.language': ['语言', 'Language'],
  'menu.new': ['新建', 'New'], 'menu.open': ['打开…', 'Open…'], 'menu.save': ['保存', 'Save'], 'menu.quit': ['退出', 'Quit'],
  'dialog.saveNativeJson': ['保存原生 JSON 副本', 'Save native JSON copy'],
  'dialog.openProject': ['打开项目', 'Open project'], 'dialog.saveProject': ['保存项目', 'Save project'], 'dialog.projectJson': ['项目 JSON', 'Project JSON'],
  'dialog.nativeProject': ['原生项目', 'Native Project'], 'dialog.cancel': ['取消', 'Cancel'], 'dialog.copy': ['复制', 'Copy'],
  'dialog.importPortable': ['导入/打开已验证的便携目录包', 'Import/open verified portable directory package'],
  'dialog.exportPortable': ['导出新便携目录包', 'Export NEW portable directory package'],
  'dialog.portableQuestion': ['导出新的独立目录包？', 'Export a new standalone directory package?'],
  'dialog.portableDetail': ['复制精确原生字节、经哈希验证的声明资源及有限运行元数据/命令（可能包含本地路径）。不包含科学输出，也不证明可重放。不会合并现有目录。', 'Copies exact native bytes, hash-verified declared resources and bounded run metadata/commands (may contain local paths). Does not include science outputs or certify replay. Existing directories are never merged.'],
  'dialog.createImaging': ['创建传感器成像示例（新 JSON 文件）', 'Create sensor imaging example (NEW JSON file)'],
  'dialog.createBeam': ['创建扩束器（选择新 JSON 文件）', 'Create beam expander (choose a NEW JSON file)'],
  'dialog.createTemplate': ['创建新光学项目 — {template}（选择新 JSON 文件）', 'Create new optical project — {template} (choose a NEW JSON file)'],
  'error.runtimeNotReady': ['私有 Python 环境尚未准备就绪。请先前往“环境”页点击“允许下载并准备环境”。', 'The private Python runtime is not ready yet. Open the Environment page and click "Allow download & prepare" first.'],
  'error.fileExists': ['所选文件名已存在。为保护既有项目与溯源附属文件，RimeOptics 不会覆盖现有文件；请在保存对话框中输入新的文件名（建议每个项目使用独立文件夹）。', 'The selected filename already exists. To protect existing projects and provenance sidecars, RimeOptics never overwrites files; enter a new filename in the Save dialog (ideally in its own project folder).'],
  'error.filePermission': ['文件操作因权限不足被拒绝（{code}）。请选择可写目录。', 'File operation denied due to permissions ({code}). Choose a writable directory.'],
  'error.diskFull': ['磁盘可用空间不足（ENOSPC），无法写入项目文件。', 'Insufficient disk space (ENOSPC) to write the project file.'],
  'error.fileGeneric': ['文件操作失败（{code}）。请检查目录权限与可用存储空间。', 'File operation failed ({code}). Check directory permissions and available storage.'],
  'dialog.copyResources': ['仅复制声明的 FILE 资源到所选目标？', 'Copy only declared FILE resources to the selected destination?'],
  'dialog.copyResourcesDetail': ['只读取当前项目目录下精确引用的路径。拒绝链接、缺失文件、哈希不匹配及路径越界。不扫描目录。原生 JSON 保持不变。', 'Reads only exact referenced paths under the current project directory. Links, missing files, hash mismatches and path escapes are refused. No directory scan. Native JSON remains unchanged.'],
  'dialog.audit': ['审计处方（不启用）', 'Audit prescription (does not activate)'],
  'dialog.auditQuestion': ['接受此预览及转换/来源审计？', 'Accept this preview and conversion/provenance audit?'],
  'dialog.auditDetail': ['请先在“资源”中查看完整审计。未知证据为未确认。不作第三方兼容性声明。不会覆盖当前文件。', 'Review the full audit in Resources first. Unknown evidence is UNCONFIRMED. No third-party compatibility claim. The current file is never overwritten.'],
  'dialog.copyResource': ['复制到新原生项目 JSON', 'Copy to NEW native Project JSON'],
  'dialog.exportAnalysis': ['导出分析', 'Export analysis'], 'dialog.analysis': ['分析', 'Analysis'],
  'dialog.exportLayoutSvg': ['导出光学剖面 SVG', 'Export optical layout SVG'],
  'dialog.exportToleranceSvg': ['导出公差/灵敏度 SVG', 'Export tolerance/sensitivity SVG'],
  'dialog.exportSweepSvg': ['导出参数扫描 SVG', 'Export parameter sweep SVG'],
  'dialog.exportTask': ['导出脱敏任务诊断', 'Export sanitized task diagnostic'], 'dialog.json': ['JSON', 'JSON'],
  'dialog.destinationRegular': ['目标必须是常规文件。', 'Destination must be a regular file.'],
  'error.busyFile': ['另一个文件操作正在进行。', 'Another file operation is in progress.'],
  'error.openProject': ['请先打开项目。', 'Open a project first.'],
  'error.locale': ['语言请求无效。', 'Invalid locale request.'],
  'error.denied': ['请求已拒绝。', 'Request denied.'],
  'dialog.resourceCopyQuestion': ['将所选字节复制到项目相对路径 {name}？', 'Copy selected bytes into project-relative {name}?'],
  'dialog.resourceCopyDetail': ['仅接受匹配的 SHA-256。现有损坏字节可能被原子替换；原生引用和项目 JSON 保持不变。', 'Only a matching SHA-256 is accepted. Existing corrupt bytes may be replaced atomically; native references and project JSON stay unchanged.'],
} as const
export type NativeMessageKey = keyof typeof dictionary
export function nativeText(locale: Locale, key: NativeMessageKey, values: Record<string, string> = {}): string {
  let text: string = dictionary[key][locale === 'zh-CN' ? 0 : 1]
  for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, () => value)
  return text
}

/** Serialize preference writes so rapid locale toggles cannot leave disk behind the UI. */
export function createLocalePersistence(write: (locale: Locale) => Promise<void>) {
  let pending = Promise.resolve()
  return (locale: Locale) => {
    const current = pending.then(() => write(locale))
    pending = current.catch(() => {})
    return current
  }
}
