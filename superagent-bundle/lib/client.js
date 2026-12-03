/**
 * SuperAgent web half (M8-B/C, presence v2) — page cursors + draggable panel.
 *
 * Hand-written ModuleLoader bundle (no build step). It registers into the
 * `shell.overlay` slot, which covers the whole app surface with a
 * pointer-events:none layer, and polls `/api/superagent/presence`:
 *
 * - every live subagent gets a colored cursor that *moves to where the work is*:
 *   it parks over the conversation area while the child is thinking / calling a
 *   tool, and glides to the produced file row in the panel when the child
 *   finishes writing one (pure DOM; the real system cursor is untouched);
 * - a compact panel lists the same children plus recently produced files; the
 *   panel can be dragged anywhere and collapsed to a small pill.
 */
window.__ModuleLoader__.load({
  id: 'superagent',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var react = require('react')
    var h = react.createElement

    var VERSION = 'm8b-2'
    var COLORS = ['#f59e0b', '#10b981', '#3b82f6', '#ec4899', '#8b5cf6', '#ef4444', '#14b8a6', '#eab308']
    var POLL_MS = 1200
    var GHOST_MS = 8000
    var POS_KEY = 'superagent.panel.pos'
    var COLLAPSE_KEY = 'superagent.panel.collapsed'

    var CSS = [
      '.__sa_layer{position:fixed;inset:0;z-index:34;pointer-events:none;overflow:hidden}',
      '.__sa_cursorwrap{position:absolute;left:0;top:0;pointer-events:none;will-change:transform;transition:transform .9s cubic-bezier(.22,1,.36,1)}',
      '.__sa_cursor{width:18px;height:18px;filter:drop-shadow(0 1px 3px rgba(0,0,0,.55))}',
      '.__sa_tag{position:absolute;left:16px;top:16px;display:flex;align-items:center;gap:4px;max-width:220px;padding:2px 6px;border-radius:999px;background:rgba(20,20,22,.82);border:1px solid rgba(255,255,255,.16);color:#f2f2f2;font-size:10px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 8px rgba(0,0,0,.35)}',
      '.__sa_tag_dot{width:5px;height:5px;border-radius:50%;flex:0 0 5px}',
      '.__sa_ring{position:absolute;left:-8px;top:-8px;width:34px;height:34px;border-radius:50%;border:2px solid currentColor;opacity:0;animation:__sa_ring .9s ease-out forwards}',
      '@keyframes __sa_ring{0%{opacity:.9;transform:scale(.25)}100%{opacity:0;transform:scale(1.5)}}',
      '.__sa_panel{position:fixed;right:10px;bottom:12px;z-index:40;display:flex;flex-direction:column;gap:6px;max-height:46vh;overflow:auto;padding:9px 10px;border:1px solid var(--dsw-alias-border-l2,#3a3a3a);border-radius:12px;background:var(--dsw-alias-bg-layer-3,rgba(28,28,30,.94));box-shadow:0 10px 30px rgba(0,0,0,.3);font-size:11px;line-height:1.35;color:var(--dsw-alias-label-primary,#e6e6e6);pointer-events:auto;min-width:190px;max-width:300px}',
      '.__sa_panel_dragging{box-shadow:0 16px 40px rgba(0,0,0,.5)}',
      '.__sa_title{font-size:10px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary,#9a9a9a);padding:0 2px 2px;display:flex;justify-content:space-between;gap:8px;align-items:center;cursor:grab;user-select:none;touch-action:none}',
      '.__sa_title:active{cursor:grabbing}',
      '.__sa_collapse{border:none;background:transparent;color:inherit;font-size:11px;cursor:pointer;padding:0 2px;line-height:1}',
      '.__sa_pill{position:fixed;z-index:40;display:flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#3a3a3a);background:var(--dsw-alias-bg-layer-3,rgba(28,28,30,.94));box-shadow:0 4px 14px rgba(0,0,0,.3);font-size:10px;color:var(--dsw-alias-label-primary,#e6e6e6);cursor:pointer;user-select:none;pointer-events:auto}',
      '.__sa_row{display:flex;align-items:flex-start;gap:6px;padding:3px 4px;border-radius:7px}',
      '.__sa_row:hover{background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.06))}',
      '.__sa_cursormini{width:12px;height:12px;flex:0 0 12px;margin-top:2px;filter:drop-shadow(0 1px 1px rgba(0,0,0,.5))}',
      '.__sa_body{display:flex;flex-direction:column;gap:1px;min-width:0}',
      '.__sa_name{font-weight:600;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px}',
      '.__sa_action{font-family:ui-monospace,Consolas,monospace;font-size:10px;color:var(--dsw-alias-label-secondary,#b9b9b9);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px}',
      '.__sa_meta{font-size:9px;color:var(--dsw-alias-label-tertiary,#8c8c8c);font-family:ui-monospace,Consolas,monospace}',
      '.__sa_dot{display:inline-block;width:5px;height:5px;border-radius:50%;margin-right:4px;vertical-align:1px}',
      '.__sa_dot_thinking{background:#3b82f6}',
      '.__sa_dot_tool{background:#10b981}',
      '.__sa_dot_settled{background:#6b7280}',
      '.__sa_dot_idle{background:#9ca3af}',
      '.__sa_section{font-size:9px;letter-spacing:.06em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary,#8c8c8c);padding:4px 2px 1px;border-top:1px solid var(--dsw-alias-border-l2,#333);margin-top:2px}',
      '.__sa_file{display:flex;align-items:center;gap:5px;padding:1px 3px;font-family:ui-monospace,Consolas,monospace;font-size:10px;color:var(--dsw-alias-label-secondary,#b9b9b9);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.__sa_file:before{content:"📄";font-size:9px}',
      '.__sa_empty{font-size:10px;color:var(--dsw-alias-label-tertiary,#8c8c8c)}',
      '@media (prefers-reduced-motion: reduce){.__sa_cursorwrap{transition:none}.__sa_ring{animation:none}}',
      '.__sa_err{position:fixed;right:12px;bottom:10px;z-index:41;font-size:10px;font-family:ui-monospace,Consolas,monospace;padding:2px 6px;border-radius:6px;background:rgba(120,30,30,.85);color:#ffd9d9;border:1px solid rgba(255,120,120,.5)}',
    ].join('')
    var tagId = 'superagent/presence.css'
    if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css="' + tagId + '"]') === null) {
      var tag = document.createElement('style')
      tag.dataset.plugin = 'superagent'
      tag.dataset.pluginCss = tagId
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    function Cursor(props) {
      var size = props.size || 18
      return h(
        'svg',
        { className: props.mini ? '__sa_cursormini' : '__sa_cursor', viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true', style: { color: props.color } },
        h('path', { d: 'M4 2l16.5 8.2-7.3 1.7L9 19.6z', fill: 'currentColor', stroke: 'rgba(0,0,0,.65)', strokeWidth: 1.4, strokeLinejoin: 'round' }),
      )
    }

    function elapsed(from, now) {
      if (!from || !now || now < from) return '0s'
      var total = Math.floor((now - from) / 1000)
      var minutes = Math.floor(total / 60)
      var seconds = total % 60
      if (minutes >= 60) return Math.floor(minutes / 60) + 'h' + (minutes % 60) + 'm'
      return minutes > 0 ? minutes + 'm' + String(seconds).padStart(2, '0') + 's' : seconds + 's'
    }

    function statusLabel(status) {
      if (status === 'thinking') return '思考中'
      if (status === 'tool') return '执行中'
      if (status === 'settled') return '已结束'
      return '待命'
    }

    function readJson(key, fallback) {
      try {
        var raw = window.localStorage.getItem(key)
        return raw === null ? fallback : JSON.parse(raw)
      } catch {
        return fallback
      }
    }

    function writeJson(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value))
      } catch {
        /* storage disabled — positions simply reset */
      }
    }

    function clamp(value, min, max) {
      return Math.max(min, Math.min(max, value))
    }

    function viewport() {
      return { w: window.innerWidth || 1200, h: window.innerHeight || 800 }
    }

    function rectOf(el) {
      if (el === null || typeof el.getBoundingClientRect !== 'function') return null
      var r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 ? r : null
    }

    /* Where does the work happen? The conversation area is anchored to the
       composer, so a cursor hovers over the stream of tool cards instead of
       floating in empty space. */
    function chatAnchor() {
      var vp = viewport()
      var composer = document.querySelector('textarea')
      var rect = rectOf(composer)
      if (rect !== null) return { x: rect.left + Math.min(Math.max(rect.width * 0.28, 60), 260), y: rect.top - 150 }
      return { x: vp.w * 0.42, y: vp.h * 0.55 }
    }

    function fileAnchor(file) {
      if (typeof file === 'string' && file.length > 0) {
        var row = document.querySelector('[data-sa-file="' + file.replace(/"/g, '\\"') + '"]')
        var rect = rectOf(row)
        if (rect !== null) return { x: rect.left + Math.min(rect.width - 24, 160), y: rect.top + rect.height / 2 }
      }
      var panel = document.querySelector('[data-sa-panel]')
      var pr = rectOf(panel)
      if (pr !== null) return { x: pr.left + pr.width * 0.72, y: pr.top + 26 }
      return chatAnchor()
    }

    /* Cursors are for *computer operations* only. Code/file work (read, write,
       edit, bash, subagent…) must stay quiet so the page is not cluttered. We
       recognise desktop/GUI tools by name; the action text already carries the
       tool name before " · ". */
    var COMPUTER_RE = /(computer|screen|screenshot|screencap|capture|desktop|gui|window|mouse|click|keyboard|keypress|type_text|browser|playwright|puppeteer|selenium|office_render|office_convert)/i

    /* A task that the user described as a computer operation (screenshot,
       desktop, browser, Office document…) also qualifies, so the cursors show
       up for the whole task instead of only while a GUI tool is in flight. */
    var COMPUTER_TASK_RE = /(电脑操作|操作电脑|桌面|屏幕|截图|鼠标|键盘|点击|双击|拖拽|浏览器|网页|窗口|Office|Excel|Word|PPT|PowerPoint|PDF|渲染|导出|打印)/i

    function toolNameOf(child) {
      var action = child.action || ''
      var cut = action.indexOf(' \u00b7 ')
      return cut >= 0 ? action.slice(0, cut) : action
    }

    function isComputerChild(child) {
      if (child === null || child === undefined) return false
      if (COMPUTER_TASK_RE.test(child.taskTitle || '') || COMPUTER_TASK_RE.test(child.title || '')) return true
      return child.status === 'tool' && COMPUTER_RE.test(toolNameOf(child))
    }

    /* Activity target: a file path inside the action text wins; otherwise the
       cursor parks over the conversation area. */
    var PATH_RE = / · (.+)$/
    function targetFor(child) {
      var m = PATH_RE.exec(child.action || '')
      if (m !== null && /[\\/]/.test(m[1])) return { kind: 'file', file: m[1] }
      return { kind: 'chat' }
    }

    function placeAround(anchor, index, vp) {
      var ring = index % 4
      var x = anchor.x + (ring - 1.5) * 26
      var y = anchor.y + (Math.floor(index / 4) % 3) * 20 - ring * 4
      return { x: clamp(x, 12, vp.w - 200), y: clamp(y, 12, vp.h - 60) }
    }

    /* Cursor memory survives polls: a child keeps its coordinates while its
       activity target does not change, and a finished child becomes a ghost
       that glides to its output row before fading out. */
    var MEM = Object.create(null)

    function remember(child, now) {
      var prev = MEM[child.sessionId]
      var key = child.action || ''
      MEM[child.sessionId] = {
        seen: now,
        taskId: child.taskId || null,
        key: key,
        name: child.name,
        colorIndex: child.colorIndex || 0,
        coords: prev ? prev.coords : null,
        computer: isComputerChild(child),
      }
      if (prev === undefined) MEM[child.sessionId].fresh = true
      return MEM[child.sessionId]
    }

    function pruneGhosts(now) {
      for (var id in MEM) {
        if (now - MEM[id].seen > GHOST_MS) delete MEM[id]
      }
    }

    function Layer(props) {
      var children = props.children
      var recent = props.recent
      var vp = viewport()
      var now = Date.now()
      pruneGhosts(now)

      var liveIds = Object.create(null)
      var entries = []
      var index = 0
      children.forEach(function (child) {
        var mem = remember(child, now)
        liveIds[child.sessionId] = true
        if (!isComputerChild(child)) return
        entries.push({ sessionId: child.sessionId, child: child, mem: mem, index: index, ghost: false })
        index += 1
      })

      /* Ghosts: children that just went away — point at their output file. */
      var ghosts = []
      for (var id in MEM) {
        if (liveIds[id]) continue
        var mem = MEM[id]
        if (mem.computer !== true) continue
        var recentEntry = null
        recent.forEach(function (item) {
          if (item.taskId !== null && item.taskId === mem.taskId) recentEntry = item
        })
        if (recentEntry !== null && recentEntry.files && recentEntry.files.length > 0) {
          MEM[id].ghostFile = recentEntry.files[0]
        }
        ghosts.push({ sessionId: id, mem: mem, ghost: true })
      }
      ghosts.sort(function (a, b) { return a.mem.seen - b.mem.seen })
      ghosts.slice(0, 4).forEach(function (g) {
        g.index = entries.length
        entries.push(g)
      })

      return h(
        'div',
        { className: '__sa_layer', 'data-sa-version': VERSION, 'aria-hidden': 'true' },
        entries.map(function (entry) {
          var isGhost = entry.ghost === true
          var child = entry.child || { sessionId: entry.sessionId, name: entry.mem.name, status: 'settled', action: '已完成', colorIndex: entry.mem.colorIndex }
          var color = COLORS[(child.colorIndex || 0) % COLORS.length]
          var target
          if (isGhost) target = { kind: 'file', file: entry.mem.ghostFile }
          else target = targetFor(child)
          var anchor = target.kind === 'file' ? fileAnchor(target.file) : chatAnchor()
          var pos = placeAround(anchor, entry.index, vp)
          var prev = entry.mem.coords
          var changed = prev !== null && (Math.abs(prev.x - pos.x) > 24 || Math.abs(prev.y - pos.y) > 24)
          MEM[entry.sessionId].coords = pos
          var ripple = changed && !isGhost ? h('span', { key: 'r' + entry.mem.seen, className: '__sa_ring' }) : null
          return h(
            'div',
            {
              className: '__sa_cursorwrap',
              key: 'cursor-' + entry.sessionId,
              style: { transform: 'translate3d(' + pos.x + 'px,' + pos.y + 'px,0)', color: color, opacity: isGhost ? 0.35 : 1 },
            },
            ripple,
            h(Cursor, { color: color }),
            h(
              'div',
              { className: '__sa_tag' },
              h('span', { className: '__sa_tag_dot', style: { background: color } }),
              h('span', null, child.name || child.sessionId),
              h('span', { style: { opacity: 0.75 } }, '· ' + (child.action || statusLabel(child.status))),
            ),
          )
        }),
      )
    }

    function Panel(props) {
      var children = props.children
      var recent = props.recent
      var now = props.now
      var dragState = react.useState(readJson(POS_KEY, null))
      var pos = dragState[0]
      var setPos = dragState[1]
      var dragRef = react.useRef(null)
      var panelRef = react.useRef(null)
      var draggingState = react.useState(false)
      var dragging = draggingState[0]
      var setDragging = draggingState[1]
      var collapseState = react.useState(readJson(COLLAPSE_KEY, false) === true)
      var collapsed = collapseState[0]
      var setCollapsed = collapseState[1]

      react.useEffect(function () {
        writeJson(COLLAPSE_KEY, collapsed)
      }, [collapsed])

      react.useEffect(function () {
        if (!dragging) return
        function onMove(event) {
          var drag = dragRef.current
          if (drag === null) return
          var vp = viewport()
          var rect = rectOf(panelRef.current)
          var width = rect === null ? 240 : rect.width
          var height = rect === null ? 160 : rect.height
          var next = {
            x: clamp(event.clientX - drag.dx, 4, Math.max(4, vp.w - width - 4)),
            y: clamp(event.clientY - drag.dy, 4, Math.max(4, vp.h - height - 4)),
          }
          drag.moved = true
          setPos(next)
        }
        function onUp() {
          setDragging(false)
          dragRef.current = null
          if (pos !== null) writeJson(POS_KEY, pos)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
        return function () {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('pointercancel', onUp)
        }
      }, [dragging, pos])

      function onDragStart(event) {
        if (event.button !== undefined && event.button !== 0) return
        var rect = rectOf(panelRef.current)
        dragRef.current = { dx: event.clientX - (rect === null ? 0 : rect.left), dy: event.clientY - (rect === null ? 0 : rect.top), moved: false }
        setDragging(true)
        if (typeof event.preventDefault === 'function') event.preventDefault()
      }

      var style = pos === null
        ? undefined
        : { left: pos.x + 'px', top: pos.y + 'px', right: 'auto', bottom: 'auto' }

      if (collapsed) {
        return h(
          'div',
          {
            className: '__sa_pill',
            style: style,
            role: 'button',
            tabIndex: 0,
            title: '展开 SuperAgent 面板',
            onClick: function () { setCollapsed(false) },
          },
          h('span', { style: { width: 6, height: 6, borderRadius: '50%', background: '#10b981', display: 'inline-block' } }),
          h('span', null, 'SA · ' + children.length),
        )
      }

      return h(
        'div',
        {
          className: '__sa_panel' + (dragging ? ' __sa_panel_dragging' : ''),
          style: style,
          ref: panelRef,
          'data-sa-version': VERSION,
          'data-sa-panel': 'true',
          role: 'complementary',
          'aria-label': 'SuperAgent 子代理在场视图',
        },
        h(
          'div',
          { className: '__sa_title', onPointerDown: onDragStart },
          h('span', null, 'SuperAgent 子代理'),
          h(
            'span',
            { style: { display: 'flex', alignItems: 'center', gap: 4 } },
            h('span', null, children.length + ' 个在跑'),
            h('button', { className: '__sa_collapse', title: '收起', onClick: function () { setCollapsed(true) } }, '\u2013'),
          ),
        ),
        children.length === 0
          ? h('div', { className: '__sa_empty' }, '暂无运行中的子代理')
          : children.map(function (child) {
            var color = COLORS[(child.colorIndex || 0) % COLORS.length]
            return h(
              'div',
              { className: '__sa_row', key: child.sessionId, title: (child.taskTitle || '') + ' ' + child.sessionId },
              h(Cursor, { color: color, mini: true }),
              h(
                'div',
                { className: '__sa_body' },
                h('div', { className: '__sa_name' }, child.name || child.sessionId),
                h(
                  'div',
                  { className: '__sa_action' },
                  h('span', { className: '__sa_dot __sa_dot_' + (child.status || 'idle') }),
                  child.action || statusLabel(child.status),
                ),
                h('div', { className: '__sa_meta' }, elapsed(child.startedAt, now) + ' · ' + statusLabel(child.status)),
              ),
            )
          }),
        recent.length > 0
          ? h(
            'div',
            null,
            h('div', { className: '__sa_section' }, '最近产出'),
            recent.map(function (entry) {
              return h(
                'div',
                { key: 'recent-' + entry.taskId, className: '__sa_row', title: entry.title },
                h(
                  'div',
                  { className: '__sa_body' },
                  h('div', { className: '__sa_name' }, entry.taskId + ' · ' + entry.title),
                  entry.files.map(function (file) {
                    return h('div', { key: 'file-' + file, className: '__sa_file', title: file, 'data-sa-file': file }, file)
                  }),
                ),
              )
            }),
          )
          : null,
      )
    }

    function Presence() {
      var state = react.useState({ children: [], recent: [], error: false })
      var snapshot = state[0]
      var setSnapshot = state[1]
      var clock = react.useState(Date.now())
      var now = clock[0]
      var setNow = clock[1]

      react.useEffect(function () {
        var alive = true
        function poll() {
          fetch('/api/superagent/presence', { method: 'POST', headers: { Accept: 'application/json' }, body: '{}' })
            .then(function (response) {
              return response.ok ? response.json() : null
            })
            .then(function (payload) {
              if (!alive) return
              if (payload === null || payload.ok !== true) {
                setSnapshot({ children: [], recent: [], error: true })
                return
              }
              var children = []
              var recent = []
              ;(payload.roots || []).forEach(function (root) {
                ;(root.children || []).forEach(function (child) {
                  if (children.length < 8) children.push(child)
                })
                ;(root.recent || []).forEach(function (entry) {
                  if (recent.length < 5) recent.push(entry)
                })
              })
              setSnapshot({ children: children, recent: recent, error: false })
            })
            .catch(function () {
              if (alive) setSnapshot({ children: [], recent: [], error: true })
            })
        }
        poll()
        var timer = window.setInterval(poll, POLL_MS)
        return function () {
          alive = false
          window.clearInterval(timer)
        }
      }, [])

      react.useEffect(function () {
        var timer = window.setInterval(function () {
          setNow(Date.now())
        }, 1000)
        return function () {
          window.clearInterval(timer)
        }
      }, [])

      if (snapshot.children.length === 0 && snapshot.recent.length === 0) {
        if (snapshot.error === true) {
          return h('div', { className: '__sa_err', title: 'SuperAgent 在场接口未连通（/api/superagent/presence）' }, 'SA \u26a0')
        }
        return null
      }
      return h(
        'div',
        null,
        snapshot.children.length > 0 ? h(Layer, { children: snapshot.children, recent: snapshot.recent }) : null,
        h(Panel, { children: snapshot.children, recent: snapshot.recent, now: now }),
      )
    }

    var inject = ['slots']

    function apply(ctx) {
      ctx.slots.inject('shell.overlay', function () {
        return ctx.slots.register(
          { name: 'shell.overlay', id: 'superagent-presence', order: 60 },
          function () {
            return h(Presence, {})
          },
        )
      })
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})