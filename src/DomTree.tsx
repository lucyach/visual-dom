import { createContext, useContext, type FC } from 'react'

function visibleChildren(node: Node): Node[] {
  return Array.from(node.childNodes).filter(
    (c) =>
      c.nodeType === Node.ELEMENT_NODE ||
      c.nodeType === Node.COMMENT_NODE ||
      (c.nodeType === Node.TEXT_NODE && c.textContent?.trim() !== ''),
  )
}

const TAG_COLOR: Record<string, string> = {
  html: 'violet', head: 'violet', body: 'violet', meta: 'violet', link: 'violet', title: 'violet',
  div: 'blue', section: 'blue', article: 'blue', main: 'blue', aside: 'blue',
  header: 'teal', footer: 'teal', nav: 'teal',
  h1: 'purple', h2: 'purple', h3: 'purple', h4: 'purple', h5: 'purple', h6: 'purple',
  p: 'green', span: 'green', a: 'green', em: 'green', strong: 'green', small: 'green',
  ul: 'orange', ol: 'orange', li: 'orange', dl: 'orange', dt: 'orange', dd: 'orange',
  table: 'red', tr: 'red', td: 'red', th: 'red', thead: 'red', tbody: 'red', tfoot: 'red',
  form: 'yellow', input: 'yellow', button: 'yellow', select: 'yellow', textarea: 'yellow', label: 'yellow',
  img: 'pink', video: 'pink', audio: 'pink', canvas: 'pink', svg: 'pink',
  code: 'cyan', pre: 'cyan', script: 'cyan', style: 'cyan',
}
function tagColor(tag: string): string { return TAG_COLOR[tag] ?? 'blue' }

// ── Line number mapping ──────────────────────────────────────────────────────

export interface LineRange { open: number; close: number }

const VOID_TAGS = new Set([
  'area','base','br','col','embed','hr','img','input',
  'link','meta','param','source','track','wbr',
])

function buildLineMap(html: string, rootNodes: Node[]): Map<Node, LineRange> {
  const map = new Map<Node, LineRange>()

  function lineAt(idx: number): number {
    return html.slice(0, idx).split('\n').length
  }

  function decodeEntities(raw: string): string {
    const ta = document.createElement('textarea')
    ta.innerHTML = raw
    return ta.value
  }

  function normalizeForMatch(value: string): string {
    return value.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  }

  function findTextLineWithEntities(text: string, from: number, to: number): number | null {
    const wanted = text.trim()
    const wantedNormalized = normalizeForMatch(wanted)
    let idx = Math.max(0, from)
    const limit = Math.min(html.length, Math.max(from, to))

    while (idx < limit) {
      if (html[idx] === '<') {
        const close = html.indexOf('>', idx + 1)
        if (close === -1 || close >= limit) break
        idx = close + 1
        continue
      }

      const start = idx
      while (idx < limit && html[idx] !== '<') idx++
      const rawChunk = html.slice(start, idx)
      const decoded = decodeEntities(rawChunk)
      if (decoded.trim() === wanted || normalizeForMatch(decoded) === wantedNormalized) {
        const visibleOffset = rawChunk.search(/\S/)
        return lineAt(start + (visibleOffset === -1 ? 0 : visibleOffset))
      }
    }

    return null
  }

  // ── Step 1: tokenize the HTML source into ordered open/close tag events ──
  interface TagEvent { type: 'open' | 'close'; tag: string; line: number; pos: number }
  interface CommentEvent { line: number; closeLine: number; pos: number }
  const events: TagEvent[] = []
  const commentEvents: CommentEvent[] = []

  let i = 0
  while (i < html.length) {
    if (html[i] !== '<') { i++; continue }
    // Skip comments
    if (html.slice(i, i + 4) === '<!--') {
      const openLine = lineAt(i)
      const end = html.indexOf('-->', i + 4)
      const closePos = end !== -1 ? end : i
      commentEvents.push({ line: openLine, closeLine: lineAt(closePos), pos: i })
      i = end !== -1 ? end + 3 : html.length
      continue
    }
    // Closing tag
    if (html[i + 1] === '/') {
      const m = html.slice(i).match(/^<\/([a-zA-Z][a-zA-Z0-9-]*)/)
      if (m) {
        events.push({ type: 'close', tag: m[1].toLowerCase(), line: lineAt(i), pos: i })
        i += m[0].length; continue
      }
    }
    // Opening tag
    const m = html.slice(i).match(/^<([a-zA-Z][a-zA-Z0-9-]*)/)
    if (m) {
      events.push({ type: 'open', tag: m[1].toLowerCase(), line: lineAt(i), pos: i })
      i += m[0].length
      // Advance past attributes, respecting quoted strings
      while (i < html.length && html[i] !== '>') {
        if (html[i] === '"')  { i++; while (i < html.length && html[i] !== '"')  i++ }
        else if (html[i] === "'") { i++; while (i < html.length && html[i] !== "'") i++ }
        i++
      }
      if (i < html.length) i++ // past '>'
      continue
    }
    i++
  }

  // ── Step 2: walk DOM in DFS order, consuming events in document order ──
  let ei = 0
  let ci = 0

  function walk(node: Node, fallbackLine = 1): void {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent?.trim()
      if (!text) return
      const from = ei > 0 ? events[ei - 1].pos : 0
      const idx = html.indexOf(text, from)
      if (idx !== -1) {
        map.set(node, { open: lineAt(idx), close: lineAt(idx) })
      } else {
        const to = ei < events.length ? events[ei].pos : html.length
        const entityLine = findTextLineWithEntities(text, from, to)
        if (entityLine !== null) {
          map.set(node, { open: entityLine, close: entityLine })
        } else {
          map.set(node, { open: fallbackLine, close: fallbackLine })
        }
      }
      return
    }

    if (node.nodeType === Node.COMMENT_NODE) {
      const from = ei > 0 ? events[ei - 1].pos : 0
      while (ci < commentEvents.length && commentEvents[ci].pos < from) ci++
      const commentEvent = ci < commentEvents.length ? commentEvents[ci++] : null
      if (commentEvent) {
        map.set(node, { open: commentEvent.line, close: commentEvent.closeLine })
      } else {
        map.set(node, { open: fallbackLine, close: fallbackLine })
      }
      return
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return

    const tag = (node as Element).tagName.toLowerCase()
    const children = visibleChildren(node)

    // Advance to the next open event for this exact tag
    while (ei < events.length && !(events[ei].type === 'open' && events[ei].tag === tag)) ei++
    const openEvent = ei < events.length ? events[ei++] : null
    const openLine = openEvent?.line ?? fallbackLine

    // Walk children — they consume all their own open/close events
    children.forEach((child) => walk(child, openLine))

    // Find matching close tag with depth counting (handles nested same-tag elements)
    // Void elements have no closing tag — skip the search to avoid consuming later events
    let closeLine = openLine
    if (openEvent && !VOID_TAGS.has(tag)) {
      let depth = 1
      while (ei < events.length) {
        const ev = events[ei++]
        if (ev.tag === tag) {
          if (ev.type === 'open') depth++
          else if (ev.type === 'close' && --depth === 0) { closeLine = ev.line; break }
        }
      }
    } else if (children.length > 0) {
      const childClose = children
        .map((child) => map.get(child)?.close ?? openLine)
        .reduce((max, line) => Math.max(max, line), openLine)
      closeLine = childClose
    }

    map.set(node, { open: openLine, close: Math.max(openLine, closeLine) })
  }

  rootNodes.forEach((node) => walk(node, 1))
  return map
}


// ── Context ──────────────────────────────────────────────────────────────────

interface TreeCtx {
  lineMap: Map<Node, LineRange>
  onHover: (range: LineRange | null) => void
}
const TreeContext = createContext<TreeCtx>({ lineMap: new Map(), onHover: () => {} })

// ── NodeBox ──────────────────────────────────────────────────────────────────

const NodeBox: FC<{ node: Node }> = ({ node }) => {
  const { lineMap, onHover } = useContext(TreeContext)
  const range = lineMap.get(node)
  const hoverHandlers = {
    onMouseEnter: () => onHover(range ?? null),
    onMouseLeave: () => onHover(null),
  }

  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent?.trim() ?? ''
    const display = text.length > 36 ? text.slice(0, 36) + '…' : text
    return (
      <div className="node-box node-text" title={text} {...hoverHandlers}>
        <span className="node-quote">"</span>
        <span className="node-text-val">{display}</span>
        <span className="node-quote">"</span>
      </div>
    )
  }

  if (node.nodeType === Node.COMMENT_NODE) {
    const text = node.textContent?.trim() ?? ''
    const display = text.length > 30 ? text.slice(0, 30) + '…' : text
    return (
      <div className="node-box node-comment" title={`<!-- ${text} -->`} {...hoverHandlers}>
        <span className="node-comment-mark">{'<!--'}</span>
        {display && <span className="node-comment-val">{display}</span>}
      </div>
    )
  }

  const el = node as Element
  const tag = el.tagName.toLowerCase()
  const id = el.getAttribute('id')
  const cls = el.getAttribute('class')

  return (
    <div className={`node-box node-el node-color-${tagColor(tag)}`} {...hoverHandlers}>
      <span className="node-tag">{tag}</span>
      {id && <span className="node-id">#{id}</span>}
      {cls && <span className="node-class">.{cls.trim().split(/\s+/).join('.')}</span>}
    </div>
  )
}

// ── TreeNode ─────────────────────────────────────────────────────────────────

const TreeNode: FC<{ node: Node }> = ({ node }) => {
  const children = node.nodeType === Node.ELEMENT_NODE ? visibleChildren(node) : []

  return (
    <div className="tree-node">
      <NodeBox node={node} />
      {children.length > 0 && (
        <>
          <div className="node-stem" />
          <div className="node-children">
            {children.map((child, i) => (
              <div key={i} className="node-child-slot">
                <TreeNode node={child} />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// ── DomTree (root) ───────────────────────────────────────────────────────────

interface DomTreeProps {
  html: string
  onNodeHover: (range: LineRange | null) => void
}

const DomTree: FC<DomTreeProps> = ({ html, onNodeHover }) => {
  const parser = new DOMParser()
  const doc = parser.parseFromString(html, 'text/html')
  const roots = visibleChildren(doc.body)
  const lineMap = buildLineMap(html, roots) as Map<Node, LineRange>

  if (roots.length === 0) {
    return <div className="dom-empty">Start typing HTML on the left…</div>
  }

  const bodyNode = (
    <div className="tree-node">
      <div
        className="node-box node-el node-color-violet"
        onMouseEnter={() => onNodeHover(null)}
        onMouseLeave={() => onNodeHover(null)}
      >
        <span className="node-tag">body</span>
      </div>
      <div className="node-stem" />
      <div className="node-children">
        {roots.map((root, i) => (
          <div key={i} className="node-child-slot">
            <TreeNode node={root} />
          </div>
        ))}
      </div>
    </div>
  )

  return (
    <TreeContext.Provider value={{ lineMap, onHover: onNodeHover }}>
      <div className="dom-tree-outer">
        <div className="dom-tree">
          {roots.length > 1 ? bodyNode : <TreeNode node={roots[0]} />}
        </div>
      </div>
    </TreeContext.Provider>
  )
}

export default DomTree
