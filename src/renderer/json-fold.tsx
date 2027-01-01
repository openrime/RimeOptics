import { useEffect, useMemo, useState } from 'react'
import type { Translator } from '../shared/i18n'
import { useI18n } from './i18n'

export type LosslessJsonNode =
  | { kind: 'null' }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'number'; raw: string }
  | { kind: 'string'; raw: string; value: string }
  | { kind: 'array'; items: LosslessJsonNode[] }
  | { kind: 'object'; entries: { keyRaw: string; key: string; value: LosslessJsonNode }[] }

export type StructuredLosslessJson = Extract<LosslessJsonNode, { kind: 'array' | 'object' }>

function isStructuredNode(node: LosslessJsonNode | undefined): node is StructuredLosslessJson {
  return node?.kind === 'array' || node?.kind === 'object'
}

function stripLeadingBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function isJsonWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

function isHexDigit(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66)
}

const MAX_JSON_PARSE_DEPTH = 128

/**
 * Strict RFC 8259 JSON parser that retains exact source lexemes for numbers, strings,
 * object key order, and duplicate keys so neither raw formatting nor tree inspection
 * ever round-trips values through lossy IEEE-754 JavaScript numbers.
 */
export function parseLosslessJson(rawText: string): { ok: true; node: LosslessJsonNode } | { ok: false } {
  const src = stripLeadingBom(rawText)
  const len = src.length
  let pos = 0

  function skipWs() {
    while (pos < len && isJsonWhitespace(src.charCodeAt(pos))) pos++
  }

  function parseStringNode(): { kind: 'string'; raw: string; value: string } | null {
    if (src.charCodeAt(pos) !== 0x22 /* " */) return null
    const start = pos
    pos++
    while (pos < len) {
      const code = src.charCodeAt(pos)
      if (code < 0x20) return null
      if (code === 0x5c /* \ */) {
        pos++
        if (pos >= len) return null
        const esc = src[pos]
        if (esc === 'u') {
          if (
            pos + 4 >= len ||
            !isHexDigit(src.charCodeAt(pos + 1)) ||
            !isHexDigit(src.charCodeAt(pos + 2)) ||
            !isHexDigit(src.charCodeAt(pos + 3)) ||
            !isHexDigit(src.charCodeAt(pos + 4))
          ) {
            return null
          }
          pos += 5
        } else if (esc === '"' || esc === '\\' || esc === '/' || esc === 'b' || esc === 'f' || esc === 'n' || esc === 'r' || esc === 't') {
          pos++
        } else {
          return null
        }
        continue
      }
      if (code === 0x22 /* " */) {
        const raw = src.slice(start, pos + 1)
        pos++
        try {
          return { kind: 'string', raw, value: JSON.parse(raw) as string }
        } catch {
          return null
        }
      }
      pos++
    }
    return null
  }

  function parseNumberNode(): { kind: 'number'; raw: string } | null {
    const start = pos
    if (src[pos] === '-') pos++
    if (pos >= len) return null
    const first = src.charCodeAt(pos)
    if (first === 0x30 /* 0 */) {
      pos++
      if (pos < len && src.charCodeAt(pos) >= 0x30 && src.charCodeAt(pos) <= 0x39) return null
    } else if (first >= 0x31 && first <= 0x39) {
      pos++
      while (pos < len && src.charCodeAt(pos) >= 0x30 && src.charCodeAt(pos) <= 0x39) pos++
    } else {
      return null
    }

    if (pos < len && src[pos] === '.') {
      pos++
      if (pos >= len || src.charCodeAt(pos) < 0x30 || src.charCodeAt(pos) > 0x39) return null
      while (pos < len && src.charCodeAt(pos) >= 0x30 && src.charCodeAt(pos) <= 0x39) pos++
    }

    if (pos < len && (src[pos] === 'e' || src[pos] === 'E')) {
      pos++
      if (pos < len && (src[pos] === '+' || src[pos] === '-')) pos++
      if (pos >= len || src.charCodeAt(pos) < 0x30 || src.charCodeAt(pos) > 0x39) return null
      while (pos < len && src.charCodeAt(pos) >= 0x30 && src.charCodeAt(pos) <= 0x39) pos++
    }

    return { kind: 'number', raw: src.slice(start, pos) }
  }

  function parseValue(depth: number): LosslessJsonNode | null {
    if (depth > MAX_JSON_PARSE_DEPTH) return null
    skipWs()
    if (pos >= len) return null
    const ch = src[pos]

    if (ch === '"') return parseStringNode()
    if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumberNode()
    if (ch === 't') {
      if (src.slice(pos, pos + 4) === 'true') {
        pos += 4
        return { kind: 'boolean', value: true }
      }
      return null
    }
    if (ch === 'f') {
      if (src.slice(pos, pos + 5) === 'false') {
        pos += 5
        return { kind: 'boolean', value: false }
      }
      return null
    }
    if (ch === 'n') {
      if (src.slice(pos, pos + 4) === 'null') {
        pos += 4
        return { kind: 'null' }
      }
      return null
    }
    if (ch === '[') {
      pos++
      skipWs()
      const items: LosslessJsonNode[] = []
      if (pos < len && src[pos] === ']') {
        pos++
        return { kind: 'array', items }
      }
      while (pos < len) {
        const item = parseValue(depth + 1)
        if (!item) return null
        items.push(item)
        skipWs()
        if (pos < len && src[pos] === ',') {
          pos++
          continue
        }
        if (pos < len && src[pos] === ']') {
          pos++
          return { kind: 'array', items }
        }
        return null
      }
      return null
    }
    if (ch === '{') {
      pos++
      skipWs()
      const entries: { keyRaw: string; key: string; value: LosslessJsonNode }[] = []
      if (pos < len && src[pos] === '}') {
        pos++
        return { kind: 'object', entries }
      }
      while (pos < len) {
        skipWs()
        const keyNode = parseStringNode()
        if (!keyNode) return null
        skipWs()
        if (pos >= len || src[pos] !== ':') return null
        pos++
        const valNode = parseValue(depth + 1)
        if (!valNode) return null
        entries.push({ keyRaw: keyNode.raw, key: keyNode.value, value: valNode })
        skipWs()
        if (pos < len && src[pos] === ',') {
          pos++
          continue
        }
        if (pos < len && src[pos] === '}') {
          pos++
          return { kind: 'object', entries }
        }
        return null
      }
      return null
    }
    return null
  }

  const root = parseValue(0)
  if (!root) return { ok: false }
  skipWs()
  if (pos !== len) return { ok: false }
  return { ok: true, node: root }
}

/**
 * Formats a LosslessJsonNode with 2-space indentation while emitting every string,
 * number, key escape, key order, and duplicate key verbatim from the original tokens.
 */
export function formatLosslessJson(node: LosslessJsonNode, indentSpaces = 2, depth = 0): string {
  switch (node.kind) {
    case 'null':
      return 'null'
    case 'boolean':
      return node.value ? 'true' : 'false'
    case 'number':
    case 'string':
      return node.raw
    case 'array': {
      if (node.items.length === 0) return '[]'
      const pad = ' '.repeat((depth + 1) * indentSpaces)
      const closePad = ' '.repeat(depth * indentSpaces)
      return `[\n${node.items.map(item => `${pad}${formatLosslessJson(item, indentSpaces, depth + 1)}`).join(',\n')}\n${closePad}]`
    }
    case 'object': {
      if (node.entries.length === 0) return '{}'
      const pad = ' '.repeat((depth + 1) * indentSpaces)
      const closePad = ' '.repeat(depth * indentSpaces)
      return `{\n${node.entries.map(e => `${pad}${e.keyRaw}: ${formatLosslessJson(e.value, indentSpaces, depth + 1)}`).join(',\n')}\n${closePad}}`
    }
  }
}

export function tryParseJson(rawText: string): { ok: true; node: LosslessJsonNode } | { ok: false } {
  return parseLosslessJson(rawText)
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function summarizeJsonMeta(
  displayText: string,
  structured: StructuredLosslessJson | undefined,
  t: Translator,
  compact = false,
): string {
  const bytes = new TextEncoder().encode(displayText).length
  const sizeText = formatByteSize(bytes)
  if (structured?.kind === 'array') {
    return compact ? `[${structured.items.length}]` : `${t('json.itemsCount', { count: structured.items.length })} · ${sizeText}`
  }
  if (structured?.kind === 'object') {
    const count = structured.entries.length
    return compact ? `{${count}}` : `${t('json.keysCount', { count })} · ${sizeText}`
  }
  const lines = displayText ? displayText.split(/\r?\n/).length : 0
  return compact ? sizeText : `${t('json.linesCount', { count: lines })} · ${sizeText}`
}

export interface JsonFoldProps {
  label: string
  value?: unknown
  rawText?: string
  /** Keep exact rawText inside <pre> without reformatting whitespace. */
  verbatim?: boolean
  /** Indents rawText losslessly (preserving exact number/string tokens, key order & duplicate keys) when valid JSON. */
  prettifyRaw?: boolean
  /** Compact layout for table cells, chat messages, and sidebar chips. */
  compact?: boolean
  className?: string
  preClassName?: string
  preAriaLabel?: string
  preTabIndex?: number
  resetKey?: string | number
}

/**
 * Universal collapsible JSON block.
 * Always collapsed by default (never open initially); expanded only by explicit user interaction.
 * Preserves supplied JSON tokens losslessly in raw view, clipboard copy, and hierarchical tree view.
 */
export function JsonFold(props: JsonFoldProps) {
  const {
    label,
    value,
    rawText,
    verbatim = false,
    prettifyRaw = false,
    compact = false,
    className,
    preClassName,
    preAriaLabel,
    preTabIndex,
    resetKey,
  } = props
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'raw' | 'tree'>('raw')
  const [treePolicy, setTreePolicy] = useState<{ gen: number; expandAll: boolean }>({ gen: 0, expandAll: false })
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setOpen(false)
    setMode('raw')
  }, [resetKey])

  const { displayText, copyText, structured } = useMemo(() => {
    if (rawText !== undefined) {
      const parsed = parseLosslessJson(rawText)
      if (parsed.ok) {
        const structuredVal = isStructuredNode(parsed.node) ? parsed.node : undefined
        const formatted = verbatim
          ? rawText
          : prettifyRaw
            ? formatLosslessJson(parsed.node, 2)
            : rawText
        return { displayText: formatted, copyText: rawText, structured: structuredVal }
      }
      return { displayText: rawText, copyText: rawText, structured: undefined }
    }
    const serialized = JSON.stringify(value, null, 2) ?? String(value)
    const parsed = parseLosslessJson(serialized)
    return {
      displayText: serialized,
      copyText: serialized,
      structured: parsed.ok && isStructuredNode(parsed.node) ? parsed.node : undefined,
    }
  }, [rawText, value, verbatim, prettifyRaw])

  const metaText = useMemo(
    () => summarizeJsonMeta(displayText, structured, t, compact),
    [displayText, structured, t, compact],
  )

  const canTreeFold = useMemo(() => {
    if (!structured) return false
    return structured.kind === 'array' ? structured.items.length > 0 : structured.entries.length > 0
  }, [structured])

  function handleCopy() {
    if (!navigator.clipboard?.writeText) return
    void navigator.clipboard.writeText(copyText).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1600)
      },
      () => {},
    )
  }

  const rootClassName = ['json-fold', compact ? 'json-fold-compact' : '', className ?? ''].filter(Boolean).join(' ')

  return (
    <details
      className={rootClassName}
      open={open}
      onToggle={event => {
        if (event.target === event.currentTarget) {
          setOpen(event.currentTarget.open)
        }
      }}
    >
      <summary className="json-fold-summary">
        <span className="json-fold-chevron" aria-hidden="true">▸</span>
        <span className="json-fold-title">{label}</span>
        <span className="json-fold-meta">
          <span className="json-fold-badge">{metaText}</span>
          <span className="json-fold-action">
            {t(open ? (compact ? 'json.collapseShort' : 'json.collapse') : (compact ? 'json.expandShort' : 'json.expand'))}
          </span>
        </span>
      </summary>
      <div className="json-fold-body">
        {open && (
          <div className="json-fold-toolbar">
            {canTreeFold && (
              <div className="json-fold-modes">
                <button
                  type="button"
                  className="json-fold-btn"
                  aria-pressed={mode === 'raw'}
                  onClick={() => setMode('raw')}
                >
                  {t('json.rawMode')}
                </button>
                <button
                  type="button"
                  className="json-fold-btn"
                  aria-pressed={mode === 'tree'}
                  onClick={() => setMode('tree')}
                >
                  {t('json.treeMode')}
                </button>
                {mode === 'tree' && (
                  <>
                    <button
                      type="button"
                      className="json-fold-btn"
                      onClick={() => setTreePolicy(prev => ({ gen: prev.gen + 1, expandAll: true }))}
                    >
                      {t('json.expandAll')}
                    </button>
                    <button
                      type="button"
                      className="json-fold-btn"
                      onClick={() => setTreePolicy(prev => ({ gen: prev.gen + 1, expandAll: false }))}
                    >
                      {t('json.collapseAll')}
                    </button>
                  </>
                )}
              </div>
            )}
            <button type="button" className="json-fold-btn json-fold-copy" onClick={handleCopy}>
              {copied ? t('json.copied') : t('json.copy')}
            </button>
          </div>
        )}
        {open && mode === 'tree' && canTreeFold && structured !== undefined ? (
          <div className="json-tree" role="tree">
            <JsonTreeNode
              key={`${treePolicy.gen}-${treePolicy.expandAll ? 'all' : 'top'}`}
              nodeKeyLabel={null}
              node={structured}
              depth={0}
              expandAll={treePolicy.expandAll}
            />
          </div>
        ) : (
          <pre className={preClassName} aria-label={preAriaLabel} tabIndex={preTabIndex}>{displayText}</pre>
        )}
      </div>
    </details>
  )
}

const INITIAL_ENTRY_LIMIT = 100
const MAX_AUTO_EXPAND_DEPTH = 4

export function JsonTreeNode({
  nodeKeyLabel,
  node,
  depth,
  expandAll,
}: {
  nodeKeyLabel: string | null
  node: LosslessJsonNode
  depth: number
  expandAll: boolean
}) {
  const { t } = useI18n()
  const initialOpen = expandAll ? depth < MAX_AUTO_EXPAND_DEPTH : depth === 0
  const [nodeOpen, setNodeOpen] = useState(initialOpen)
  const [limit, setLimit] = useState(INITIAL_ENTRY_LIMIT)

  const keyPrefix = nodeKeyLabel !== null ? (
    <>
      <span className="json-tree-key">{nodeKeyLabel}</span>
      {': '}
    </>
  ) : null

  if (!isStructuredNode(node)) {
    return (
      <div className="json-tree-leaf" role="treeitem">
        {keyPrefix}
        {renderLosslessPrimitive(node)}
      </div>
    )
  }

  const isArray = node.kind === 'array'
  const totalCount = isArray ? node.items.length : node.entries.length

  if (totalCount === 0) {
    return (
      <div className="json-tree-leaf" role="treeitem">
        {keyPrefix}
        <span>{isArray ? '[]' : '{}'}</span>
      </div>
    )
  }

  const openBracket = isArray ? '[' : '{'
  const closeBracket = isArray ? ']' : '}'
  const collapsedHint = isArray
    ? `${t('json.itemsCount', { count: totalCount })}`
    : `${node.entries.slice(0, 3).map(e => e.key).join(', ')}${totalCount > 3 ? ', …' : ''}`

  const visibleCount = Math.min(totalCount, limit)
  const remaining = totalCount - visibleCount

  return (
    <details
      className="json-tree-node"
      role="treeitem"
      aria-expanded={nodeOpen}
      open={nodeOpen}
      onToggle={event => {
        if (event.target === event.currentTarget) {
          setNodeOpen(event.currentTarget.open)
        }
      }}
    >
      <summary className="json-tree-summary">
        {keyPrefix}
        <span>{openBracket}</span>
        {!nodeOpen && (
          <>
            <span className="json-tree-preview"> {collapsedHint} </span>
            <span>{closeBracket}</span>
          </>
        )}
      </summary>
      {nodeOpen && (
        <>
          {isArray
            ? node.items.slice(0, visibleCount).map((childNode, idx) => (
                <JsonTreeNode
                  key={idx}
                  nodeKeyLabel={`[${idx}]`}
                  node={childNode}
                  depth={depth + 1}
                  expandAll={expandAll}
                />
              ))
            : node.entries.slice(0, visibleCount).map((entry, idx) => (
                <JsonTreeNode
                  key={`${idx}:${entry.keyRaw}`}
                  nodeKeyLabel={entry.keyRaw}
                  node={entry.value}
                  depth={depth + 1}
                  expandAll={expandAll}
                />
              ))}
          {remaining > 0 && (
            <button
              type="button"
              className="json-fold-btn json-tree-more"
              onClick={() => setLimit(prev => prev + INITIAL_ENTRY_LIMIT)}
            >
              {t('json.showMore', { count: remaining })}
            </button>
          )}
          <div className="json-tree-closing">{closeBracket}</div>
        </>
      )}
    </details>
  )
}

function renderLosslessPrimitive(node: Exclude<LosslessJsonNode, StructuredLosslessJson>) {
  if (node.kind === 'null') return <span className="json-tree-null">null</span>
  if (node.kind === 'string') return <span className="json-tree-str">{node.raw}</span>
  if (node.kind === 'number') return <span className="json-tree-num">{node.raw}</span>
  return <span className="json-tree-bool">{String(node.value)}</span>
}

export function isCollapsibleJsonString(raw: string, minScalarArrayLength = 40): boolean {
  const trimmed = raw.trim()
  if (trimmed.length < 2) return false
  const first = trimmed[0]
  const last = trimmed[trimmed.length - 1]
  if (!((first === '{' && last === '}') || (first === '[' && last === ']'))) return false
  const parsed = parseLosslessJson(trimmed)
  if (!parsed.ok || !isStructuredNode(parsed.node)) return false
  if (parsed.node.kind === 'array') {
    if (parsed.node.items.length === 0) return false
    return (
      trimmed.includes('\n') ||
      trimmed.length >= minScalarArrayLength ||
      parsed.node.items.some(item => isStructuredNode(item))
    )
  }
  return parsed.node.entries.length > 0
}

export type RichTextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'code'; language: string; code: string }
  | { kind: 'json'; rawText: string }

const JSON_FENCE_LANGS = new Set(['json', 'jsonc', 'json5', 'jsonl'])

function findBalancedJsonEnd(source: string, start: number): number {
  const openChar = source[start]
  if (openChar !== '{' && openChar !== '[') return -1

  let k = start + 1
  while (k < source.length && (source[k] === ' ' || source[k] === '\t' || source[k] === '\r' || source[k] === '\n')) {
    k++
  }
  if (k >= source.length) return -1
  const firstToken = source[k]
  if (openChar === '{' && firstToken !== '"' && firstToken !== '}') return -1
  if (openChar === '[' && !['"', '{', '[', ']', '-', 't', 'f', 'n'].includes(firstToken) && !(firstToken >= '0' && firstToken <= '9')) {
    return -1
  }

  const stack: ('}' | ']')[] = [openChar === '{' ? '}' : ']']
  let inString = false
  let escaped = false

  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i]
    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === '"') {
        inString = false
        continue
      }
      if (ch.charCodeAt(0) < 0x20) return -1
      continue
    }

    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      stack.push('}')
    } else if (ch === '[') {
      stack.push(']')
    } else if (ch === '}' || ch === ']') {
      const expected = stack.pop()
      if (ch !== expected) return -1
      if (stack.length === 0) return i
    }
  }
  return -1
}

function scanPlainTextForJson(chunk: string): RichTextSegment[] {
  if (!chunk.includes('{') && !chunk.includes('[')) {
    return chunk ? [{ kind: 'text', text: chunk }] : []
  }

  const segments: RichTextSegment[] = []
  let textStart = 0
  let i = 0

  while (i < chunk.length) {
    const ch = chunk[i]
    if (ch === '{' || ch === '[') {
      const prev = i > 0 ? chunk[i - 1] : ''
      const boundaryBefore = i === 0 || /[\s:：=([\n\r>,-]/.test(prev)
      if (boundaryBefore) {
        const end = findBalancedJsonEnd(chunk, i)
        if (end > i) {
          const candidate = chunk.slice(i, end + 1)
          if (isCollapsibleJsonString(candidate, 60)) {
            if (i > textStart) {
              segments.push({ kind: 'text', text: chunk.slice(textStart, i) })
            }
            segments.push({ kind: 'json', rawText: candidate })
            i = end + 1
            textStart = i
            continue
          }
        }
      }
    }
    i++
  }

  if (textStart < chunk.length) {
    segments.push({ kind: 'text', text: chunk.slice(textStart) })
  }
  return segments
}

export function extractJsonSegments(text: string, options?: { isStreaming?: boolean }): RichTextSegment[] {
  if (!text) return []
  const segments: RichTextSegment[] = []
  const fenceRegex = /```([A-Za-z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)```/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push(...scanPlainTextForJson(text.slice(lastIndex, match.index)))
    }
    const lang = (match[1] ?? '').trim().toLowerCase()
    const body = match[2] ?? ''
    const trimmedBody = body.trim()
    if (JSON_FENCE_LANGS.has(lang) || (!lang && isCollapsibleJsonString(trimmedBody, 2))) {
      segments.push({ kind: 'json', rawText: trimmedBody || body })
    } else {
      segments.push({ kind: 'code', language: lang, code: body.replace(/\r?\n$/, '') })
    }
    lastIndex = fenceRegex.lastIndex
  }

  const tail = text.slice(lastIndex)
  if (tail) {
    if (options?.isStreaming) {
      const openFence = /```([A-Za-z0-9_+-]*)[ \t]*\r?\n([\s\S]*)$/.exec(tail)
      if (openFence) {
        if (openFence.index > 0) {
          segments.push(...scanPlainTextForJson(tail.slice(0, openFence.index)))
        }
        const lang = (openFence[1] ?? '').trim().toLowerCase()
        const body = openFence[2] ?? ''
        const looksLikeJsonStart = !lang && /^\s*[{[]\s*(?:"|\r|\n|\[|\{)/.test(body)
        if (JSON_FENCE_LANGS.has(lang) || looksLikeJsonStart) {
          segments.push({ kind: 'json', rawText: body })
        } else {
          segments.push({ kind: 'code', language: lang, code: body })
        }
        return segments
      }
    }
    segments.push(...scanPlainTextForJson(tail))
  }

  return segments
}

export function RichTextWithJsonFold({
  text,
  isStreaming = false,
}: {
  text: string
  isStreaming?: boolean
}) {
  const { t } = useI18n()
  const segments = useMemo(() => extractJsonSegments(text, { isStreaming }), [text, isStreaming])

  if (segments.length === 0) return null
  if (segments.length === 1 && segments[0].kind === 'text') {
    return <>{segments[0].text}</>
  }

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.kind === 'text') {
          return <span key={idx}>{seg.text}</span>
        }
        if (seg.kind === 'json') {
          return (
            <JsonFold
              key={idx}
              compact
              label={t('json.blockLabel')}
              rawText={seg.rawText}
              verbatim
            />
          )
        }
        return (
          <pre key={idx} className="agent-code-block">{seg.code}</pre>
        )
      })}
    </>
  )
}
