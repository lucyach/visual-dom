import { useState, useRef, useCallback, type CSSProperties, type KeyboardEvent } from 'react'
import DomTree, { type LineRange } from './DomTree'

// Void elements that never get an auto-closing tag
const VOID_TAGS = new Set([
  'area','base','br','col','embed','hr','img','input',
  'link','meta','param','source','track','wbr',
])

function getIndent(line: string): string {
  return line.match(/^(\s*)/)?.[1] ?? ''
}

const DEFAULT_HTML = `<main class="page">
  <header id="site-header">
    <h1>Visual DOM</h1>
    <nav>
      <a href="#about">About</a>
      <a href="#features">Features</a>
    </nav>
  </header>
  <section id="about">
    <h2>What is the DOM?</h2>
    <p>
      The <strong>Document Object Model</strong> represents your
      <em>HTML</em> as a tree of nodes.
    </p>
  </section>
  <section id="features">
    <h2>Features</h2>
    <ul>
      <li>Live <strong>HTML editor</strong></li>
      <li>Instant tree updates</li>
      <li>Hover to <em>highlight</em> source lines</li>
    </ul>
  </section>
  <footer>
    <small>&copy; 2026 Visual DOM</small>
    <img src="logo.png" alt="Logo" />
    <input type="text" placeholder="Search…" />
    <br />
  </footer>
</main>`

function App() {
  const [html, setHtml] = useState(DEFAULT_HTML)
  const [splitPct, setSplitPct] = useState(40)
  const [hoveredRange, setHoveredRange] = useState<LineRange | null>(null)
  const [editorScrollTop, setEditorScrollTop] = useState(0)

  function lineStyle(lineNum: number, lineCount = 1): CSSProperties {
    if (!textareaRef.current) return { display: 'none' }
    const cs = getComputedStyle(textareaRef.current)
    const lineHeight = parseFloat(cs.lineHeight)
    const paddingTop = parseFloat(cs.paddingTop)
    return {
      top: paddingTop + (lineNum - 1) * lineHeight - editorScrollTop,
      height: lineHeight * lineCount,
    }
  }

  const isDragging = useRef(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const onMouseDown = useCallback(() => {
    isDragging.current = true
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])
  const onMouseMove = useCallback((e: React.MouseEvent) => {
    if (!isDragging.current || !containerRef.current) return
    const rect = containerRef.current.getBoundingClientRect()
    const pct = ((e.clientX - rect.left) / rect.width) * 100
    setSplitPct(Math.min(Math.max(pct, 20), 80))
  }, [])

  const onMouseUp = useCallback(() => {
    isDragging.current = false
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  }, [])

  // ── Smart editor keyboard handling ────────────────────────────────────────
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget
    const { value, selectionStart: ss, selectionEnd: se } = ta

    // Helper: apply a new value and restore cursor
    function apply(next: string, cursor: number) {
      // Use execCommand so the native undo stack stays intact
      ;(ta as HTMLTextAreaElement & { _reactFiber?: unknown })
      // React controlled – we mutate via input event trick
      const nativeSet = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype, 'value',
      )!.set!
      nativeSet.call(ta, next)
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      ta.setSelectionRange(cursor, cursor)
    }

    // ── Tab: insert 2 spaces (or remove 2 spaces on shift) ──────────────────
    if (e.key === 'Tab') {
      e.preventDefault()
      const SPACES = '  '
      if (e.shiftKey) {
        // Remove up to 2 leading spaces from the current line
        const lineStart = value.lastIndexOf('\n', ss - 1) + 1
        const before = value.slice(lineStart, ss)
        const trimmed = before.replace(/^ {1,2}/, '')
        const removed = before.length - trimmed.length
        if (removed > 0) {
          const next = value.slice(0, lineStart) + trimmed + value.slice(ss)
          apply(next, ss - removed)
        }
      } else {
        const next = value.slice(0, ss) + SPACES + value.slice(se)
        apply(next, ss + SPACES.length)
      }
      return
    }

    // ── Enter: auto-indent + detect open tag for inner indent ───────────────
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      const lineStart = value.lastIndexOf('\n', ss - 1) + 1
      const currentLine = value.slice(lineStart, ss)
      const indent = getIndent(currentLine)

      // Check if cursor is between an opening and closing tag: <tag>|</tag>
      const between = value.slice(0, ss).match(/<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*)?>$/)
      const closingAhead = value.slice(se).match(/^<\/([a-zA-Z][a-zA-Z0-9-]*)>/)

      if (between && closingAhead && between[1].toLowerCase() === closingAhead[1].toLowerCase()) {
        // Expand: put cursor on indented inner line, closing tag on next
        const inner = indent + '  '
        const inserted = '\n' + inner + '\n' + indent
        const next = value.slice(0, ss) + inserted + value.slice(se)
        apply(next, ss + 1 + inner.length)
      } else {
        const inserted = '\n' + indent
        const next = value.slice(0, ss) + inserted + value.slice(se)
        apply(next, ss + inserted.length)
      }
      return
    }

    // ── > : auto-close tag if just typed an opening tag ─────────────────────
    if (e.key === '>') {
      // Let the '>' be inserted first by not preventing default,
      // but we need to act after — use a microtask
      setTimeout(() => {
        const ta2 = textareaRef.current
        if (!ta2) return
        const v2 = ta2.value
        const cur = ta2.selectionStart
        // Look back for the tag name
        const before2 = v2.slice(0, cur)
        const match = before2.match(/<([a-zA-Z][a-zA-Z0-9-]*)(\s[^<]*)?>$/)
        if (!match) return
        const tag = match[1].toLowerCase()
        if (VOID_TAGS.has(tag)) return
        // Don't add if it's a closing tag
        if (before2.match(/<\/[a-zA-Z][a-zA-Z0-9-]*>$/)) return
        const closing = `</${tag}>`
        const next = v2.slice(0, cur) + closing + v2.slice(cur)
        const nativeSet = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype, 'value',
        )!.set!
        nativeSet.call(ta2, next)
        ta2.dispatchEvent(new Event('input', { bubbles: true }))
        ta2.setSelectionRange(cur, cur)
      }, 0)
      return
    }

    // ── " and ' : wrap selection or insert pair ──────────────────────────────
    if (e.key === '"' || e.key === "'") {
      if (ss !== se) {
        e.preventDefault()
        const q = e.key
        const next = value.slice(0, ss) + q + value.slice(ss, se) + q + value.slice(se)
        apply(next, se + 2)
      }
      return
    }

    // ── Backspace: remove paired closing tag if cursor is between open+close ─
    if (e.key === 'Backspace') {
      const before = value.slice(0, ss)
      const after = value.slice(se)
      // If we just have an empty tag pair like <span>|</span>, delete both
      const openMatch = before.match(/<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*)?>$/)
      const closeMatch = after.match(/^<\/([a-zA-Z][a-zA-Z0-9-]*)>/)
      if (ss === se && openMatch && closeMatch &&
          openMatch[1].toLowerCase() === closeMatch[1].toLowerCase()) {
        e.preventDefault()
        const removeOpen = openMatch[0].length
        const removeClose = closeMatch[0].length
        const next = value.slice(0, ss - removeOpen) + value.slice(se + removeClose)
        apply(next, ss - removeOpen)
      }
    }
  }, [])

  return (
    <div className="app-root">
      <header className="app-header">
        <span className="logo">&lt;/&gt;</span>
        <h1>Visual DOM</h1>
        <span className="subtitle">By Lucy Acheson in 2026</span>
      </header>

      <div
        className="split-container"
        ref={containerRef}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      >
        {/* Left: editor */}
        <div className="pane editor-pane" style={{ width: `${splitPct}%` }}>
          <div className="pane-header">HTML Editor</div>
          <div className="editor-wrapper">
            {hoveredRange && hoveredRange.close > hoveredRange.open + 1 && (
              <div className="editor-line-hl editor-line-hl-fill"
                style={lineStyle(hoveredRange.open + 1, hoveredRange.close - hoveredRange.open - 1)}
                aria-hidden="true" />
            )}
            {hoveredRange && (
              <div className="editor-line-hl" style={lineStyle(hoveredRange.open)} aria-hidden="true" />
            )}
            {hoveredRange && hoveredRange.close !== hoveredRange.open && (
              <div className="editor-line-hl" style={lineStyle(hoveredRange.close)} aria-hidden="true" />
            )}
            <textarea
              ref={textareaRef}
              className="editor"
              value={html}
              onChange={(e) => setHtml(e.target.value)}
              onScroll={(e) => setEditorScrollTop(e.currentTarget.scrollTop)}
              onKeyDown={onKeyDown}
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              wrap="off"
            />
          </div>
        </div>

        {/* Divider */}
        <div className="divider" onMouseDown={onMouseDown} />

        {/* Right: tree */}
        <div className="pane tree-pane" style={{ width: `${100 - splitPct}%` }}>
          <div className="pane-header">DOM Tree</div>
          <div className="tree-scroll">
            <DomTree html={html} onNodeHover={setHoveredRange} />
          </div>
        </div>
      </div>
    </div>
  )
}

export default App
