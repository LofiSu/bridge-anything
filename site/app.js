/* Bridge Anything landing page — interactions. Depends on data.js. No external libraries. */
const REPO = 'https://github.com/LofiSu/bridge-anything/blob/main/'
const SVGNS = 'http://www.w3.org/2000/svg'
const $ = (s, r = document) => r.querySelector(s)
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const md = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>')
function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(SVGNS, tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') n.textContent = v
    else n.setAttribute(k, v)
  }
  if (parent) parent.appendChild(n)
  return n
}

/* ------------------------------------------------------------------ */
/* Chrome: progress, nav spy, reveal                                   */
/* ------------------------------------------------------------------ */
const navLinks = [...document.querySelectorAll('#topnav a')]
const navTargets = navLinks.map(a => document.getElementById(a.getAttribute('href').slice(1)))

/* Side TOC: built from the chapter headings. On desktop it is a thin rail on the left edge that opens on hover;
   entries near the pointer grow and the rest shrink back, like the macOS Dock. On touch screens it opens from a button. */
const chapterEls = [...document.querySelectorAll('section.chapter')]
const sideToc = $('#sideToc')
sideToc.innerHTML = `<button type="button" class="side-toc-toggle" aria-expanded="false" aria-controls="sideTocList">目录</button>
  <ol id="sideTocList">${chapterEls.map((s, i) => `<li style="--i:${i}"><a href="#${s.id}"><span class="tick" aria-hidden="true"></span><span class="n">${String(i + 1).padStart(2, '0')}</span><span class="t">${esc(s.querySelector('.chapter-head h2').textContent)}</span></a></li>`).join('')}</ol>`
const tocItems = [...sideToc.querySelectorAll('li')]
const tocToggle = sideToc.querySelector('.side-toc-toggle')
const railMode = matchMedia('(hover: hover) and (pointer: fine) and (min-width: 1101px)')
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
let tocCenters = [], tocFrame = 0
function measureToc() {
  // Transforms don't change layout, so these centres stay valid while entries are magnified.
  tocCenters = tocItems.map(li => { const r = li.getBoundingClientRect(); return r.top + r.height / 2 })
}
function magnifyToc(y) {
  tocItems.forEach((li, i) => {
    const t = Math.max(0, 1 - Math.abs(y - tocCenters[i]) / 110)
    const e = t * t * (3 - 2 * t) // smoothstep falloff
    li.style.setProperty('--s', (1 + 0.38 * e).toFixed(3))
    li.style.setProperty('--e', e.toFixed(3))
  })
}
function resetToc() { tocItems.forEach(li => { li.style.removeProperty('--s'); li.style.removeProperty('--e') }) }
sideToc.addEventListener('mouseenter', () => { if (railMode.matches) measureToc() })
sideToc.addEventListener('mousemove', ev => {
  if (!railMode.matches || reduceMotion.matches) return
  cancelAnimationFrame(tocFrame)
  tocFrame = requestAnimationFrame(() => magnifyToc(ev.clientY))
})
sideToc.addEventListener('mouseleave', () => { cancelAnimationFrame(tocFrame); resetToc() })
function setTocOpen(open) {
  sideToc.classList.toggle('open', open)
  tocToggle.setAttribute('aria-expanded', String(open))
}
tocToggle.addEventListener('click', () => setTocOpen(!sideToc.classList.contains('open')))
sideToc.addEventListener('click', ev => { if (ev.target.closest('a')) { setTocOpen(false); resetToc(); ev.target.closest('a').blur() } })
document.addEventListener('click', ev => { if (!sideToc.contains(ev.target)) setTocOpen(false) })
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') setTocOpen(false) })
addEventListener('resize', () => { resetToc(); if (railMode.matches) setTocOpen(false) })

function onScroll() {
  const max = document.documentElement.scrollHeight - innerHeight
  $('#progress').style.width = `${Math.min(100, (scrollY / Math.max(1, max)) * 100)}%`
  $('#topbar').classList.toggle('scrolled', scrollY > 8)
  let idx = -1
  navTargets.forEach((s, i) => { if (s && s.getBoundingClientRect().top < 160) idx = i })
  navLinks.forEach((a, i) => a.classList.toggle('active', i === idx))
  let cur = -1
  chapterEls.forEach((s, i) => { if (s.getBoundingClientRect().top < innerHeight * 0.35) cur = i })
  tocItems.forEach((li, i) => li.classList.toggle('active', i === cur))
}
addEventListener('scroll', onScroll, { passive: true }); onScroll()
const io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target) }
}, { rootMargin: '0px 0px -8% 0px' }) : null
document.querySelectorAll('.reveal').forEach(n => io ? io.observe(n) : n.classList.add('in'))

/* ------------------------------------------------------------------ */
/* Hero line-art                                                       */
/* ------------------------------------------------------------------ */
function renderHero() {
  const W = 1140, Hh = 360, cx = W / 2, cy = 175
  const left = ['Claude Code', 'Codex', 'Pi', 'Hermes', 'Grok Build', 'OpenCode']
  const right = [['Telegram', 'var(--msg)'], ['签名 Webhook', 'var(--sec)'], ['任务 Worker', 'var(--task)'], ['共享记忆', 'var(--store)'], ['审计日志', 'var(--ink-3)'], ['历史归档', 'var(--arch)']]
  const svg = el('svg', { viewBox: `0 0 ${W} ${Hh}` })
  const step = 52, y0 = cy - step * 2.5
  el('text', { class: 'side-label', x: 250, y: 18, 'text-anchor': 'end', text: 'MCP 客户端' }, svg)
  el('text', { class: 'side-label', x: W - 250, y: 18, text: '通道 · 执行 · 存储' }, svg)
  const wires = []
  left.forEach((name, i) => {
    const y = y0 + i * step
    el('text', { class: 'name', x: 250, y: y + 5, 'text-anchor': 'end', text: name }, svg)
    const d = `M262,${y} C${cx - 190},${y} ${cx - 180},${cy} ${cx - 92},${cy}`
    wires.push({ d, c: 'var(--accent)', rev: i % 3 === 2 })
  })
  right.forEach(([name, c], i) => {
    const y = y0 + i * step
    el('text', { class: 'name', x: W - 250, y: y + 5, text: name, style: `fill:${c}` }, svg)
    const d = `M${cx + 92},${cy} C${cx + 180},${cy} ${cx + 190},${y} ${W - 262},${y}`
    wires.push({ d, c, rev: i === 4 })
  })
  const wireLayer = el('g', {}, svg)
  wires.forEach((w, i) => {
    el('path', { class: 'wire', d: w.d, id: `hw${i}` }, wireLayer)
  })
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!reduce) wires.forEach((w, i) => {
    for (let j = 0; j < 2; j++) {
      const begin = `${(i * 0.37 + j * 1.9) % 3.8}s`
      const dot = el('circle', { r: 3.2, style: `fill:${w.c}`, visibility: 'hidden' }, svg)
      el('set', { attributeName: 'visibility', to: 'visible', begin }, dot)
      const am = el('animateMotion', { dur: '3.8s', repeatCount: 'indefinite', begin, ...(w.rev ? { keyPoints: '1;0', keyTimes: '0;1', calcMode: 'linear' } : {}) }, dot)
      el('mpath', { href: `#hw${i}` }, am)
    }
  })
  if (!reduce) {
    const p = el('circle', { class: 'pulse', cx, cy, r: 84 }, svg)
    el('animate', { attributeName: 'r', values: '84;118', dur: '3s', repeatCount: 'indefinite' }, p)
    el('animate', { attributeName: 'opacity', values: '.45;0', dur: '3s', repeatCount: 'indefinite' }, p)
  }
  el('circle', { class: 'core-ring', cx, cy, r: 88 }, svg)
  el('text', { class: 'core-s', x: cx, y: cy - 26, 'text-anchor': 'middle', text: 'stdio · HTTP · CLI' }, svg)
  el('text', { class: 'core-t', x: cx, y: cy + 8, 'text-anchor': 'middle', text: 'Bridge' }, svg)
  el('text', { class: 'core-s', x: cx, y: cy + 34, 'text-anchor': 'middle', text: 'bridge.sqlite · WAL' }, svg)
  $('#heroArt').appendChild(svg)
}

/* ------------------------------------------------------------------ */
/* 03 Architecture diagram (open line-art)                             */
/* ------------------------------------------------------------------ */
const arch = { svg: null, sel: null, filter: null, hot: null, dots: null }
// Two edges cross between the caller and entry layers; pin each label to its own end of the X.
const LABEL_PIN = { 'magpie-stdio': [330, 102], 'agents-http': [316, 126] }
function renderArch() {
  const svg = el('svg', { viewBox: '0 0 1180 668', role: 'img', 'aria-label': 'Bridge Anything 总体架构图' })
  arch.svg = svg
  const defs = el('defs', {}, svg)
  for (const [k, g] of Object.entries({ def: { c: 'var(--ink-3)' }, ...GROUPS })) {
    const m = el('marker', { id: `arr-${k}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs)
    el('path', { d: 'M0,0 L10,5 L0,10 z', style: `fill:${g.c}` }, m)
  }
  LAYERS.forEach(([name, y], i) => {
    if (i) el('line', { class: 'layer-guide', x1: 18, x2: 1170, y1: y - 26, y2: y - 26 }, svg)
    el('text', { class: 'layer-label', x: 18, y: y + H / 2 + 4, text: name }, svg)
  })
  el('line', { x1: 670, y1: 236, x2: 670, y2: 646, stroke: 'var(--line)', 'stroke-dasharray': '5 5' }, svg)
  el('text', { class: 'split-label', x: 660, y: 662, 'text-anchor': 'end', text: '← 通信与执行' }, svg)
  el('text', { class: 'split-label', x: 680, y: 662, text: '导出与归档 →' }, svg)
  const edgeLayer = el('g', {}, svg)
  for (const e of EDGES) {
    const g = el('g', { class: 'edge', style: `--c:${GROUPS[e.g].c}` }, edgeLayer)
    const geo = edgeGeom(e)
    const pin = LABEL_PIN[`${e.a}-${e.b}`]
    if (pin) [geo.mx, geo.my] = pin
    el('path', { id: edgeKey(e.a, e.b), d: geo.d, 'marker-end': 'url(#arr-def)' }, g)
    if (e.label) {
      const w = e.label.length * 6.6 + 10
      el('rect', { class: 'edge-label-bg', x: geo.mx - w / 2, y: geo.my - 9, width: w, height: 15, rx: 3 }, g)
      el('text', { x: geo.mx, y: geo.my + 2, 'text-anchor': 'middle', text: e.label }, g)
    }
    e.elm = g
  }
  arch.dots = el('g', {}, svg)
  const nodeLayer = el('g', {}, svg)
  for (const n of NODES) {
    const c = GROUPS[n.g[0]].c
    const g = el('g', { class: 'node', tabindex: 0, role: 'button', 'aria-label': n.t1, style: `--c:${c}` }, nodeLayer)
    el('rect', { class: 'hit', x: n.x - 4, y: n.y, width: n.w + 4, height: H, rx: 6 }, g)
    el('rect', { class: 'bar', x: n.x, y: n.y + 10, width: 2.5, height: H - 20, rx: 1, style: `fill:${c}` }, g)
    el('text', { class: 't1', x: n.x + 13, y: n.y + 25, text: n.t1 }, g)
    el('text', { class: 't2', x: n.x + 13, y: n.y + 43, text: n.t2 }, g)
    g.addEventListener('mouseenter', () => { if (!arch.hot) highlight(neighborhood(n.id), n.g[0]) })
    g.addEventListener('mouseleave', () => { if (!arch.hot) restoreHighlight() })
    g.addEventListener('click', () => selectNode(n.id))
    g.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); selectNode(n.id) } })
    n.elm = g
  }
  $('#archDiagram').appendChild(svg)

  const filters = $('#archFilters')
  const all = [['all', '全部组件', 'var(--ink-3)'], ...Object.entries(GROUPS).map(([k, g]) => [k, g.name, g.c])]
  filters.innerHTML = all.map(([k, name, c]) => `<button type="button" class="${k === 'all' ? 'on' : ''}" data-k="${k}" style="--c:${c}">${name}</button>`).join('')
  filters.querySelectorAll('button').forEach(b => b.onclick = () => {
    filters.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b))
    arch.filter = b.dataset.k === 'all' ? null : b.dataset.k
    resetStory()
    restoreHighlight()
  })
}
function neighborhood(id) {
  const nodes = new Set([id]), edges = new Set()
  for (const e of EDGES) if (e.a === id || e.b === id) { nodes.add(e.a); nodes.add(e.b); edges.add(edgeKey(e.a, e.b)) }
  return { nodes, edges }
}
function highlight({ nodes, edges }, group) {
  arch.svg.classList.add('dim')
  for (const n of NODES) n.elm.classList.toggle('hot', nodes.has(n.id))
  for (const e of EDGES) {
    const hot = edges.has(edgeKey(e.a, e.b))
    const g = group && GROUPS[group] ? group : e.g
    e.elm.classList.toggle('hot', hot)
    e.elm.style.setProperty('--c', GROUPS[hot ? g : e.g].c)
    e.elm.querySelector('path').setAttribute('marker-end', `url(#arr-${hot ? g : 'def'})`)
  }
}
function clearHighlight() {
  arch.svg.classList.remove('dim')
  for (const n of NODES) n.elm.classList.remove('hot')
  for (const e of EDGES) { e.elm.classList.remove('hot'); e.elm.querySelector('path').setAttribute('marker-end', 'url(#arr-def)') }
}
function restoreHighlight() {
  if (arch.hot) return highlight(arch.hot, arch.hot.group)
  if (arch.filter) {
    const nodes = new Set(NODES.filter(n => n.g.includes(arch.filter)).map(n => n.id))
    const edges = new Set(EDGES.filter(e => nodes.has(e.a) && nodes.has(e.b)).map(e => edgeKey(e.a, e.b)))
    return highlight({ nodes, edges }, arch.filter)
  }
  clearHighlight()
}
function selectNode(id) {
  arch.sel = id
  for (const n of NODES) n.elm.classList.toggle('sel', n.id === id)
  const n = nodeById[id]
  const rel = [...neighborhood(id).nodes].filter(x => x !== id)
  const box = $('#archNote')
  box.style.setProperty('--c', GROUPS[n.g[0]].c)
  box.innerHTML = `
    <div class="note-kicker">组件 · ${LAYERS[n.layer][0]} · ${n.g.map(g => GROUPS[g].name).join(' / ')}</div>
    <h4>${esc(n.t1)}</h4>
    <p>${md(n.desc)}</p>
    <ul>${n.bullets.map(b => `<li>${md(b)}</li>`).join('')}</ul>
    <div class="src-links">源码：${n.files.map(f => `<a href="${REPO}${f}" target="_blank" rel="noopener">${esc(f)}</a>`).join(' · ')}</div>
    <div class="rel-links">相连组件：${rel.map(r => `<button type="button" data-id="${r}">${esc(nodeById[r].t1)}</button>`).join('、')}</div>`
  box.querySelectorAll('.rel-links button').forEach(b => b.onclick = () => selectNode(b.dataset.id))
}
function archNoteIntro() {
  $('#archNote').innerHTML = `<div class="note-kicker">组件说明</div><h4>点击图中的任意组件</h4>
    <p>这里会显示该组件的职责、关键约束、源码位置，以及和它直接相连的组件。</p>
    <p>建议先看 <button type="button" class="act" style="font-size:15px;margin:0" data-id="core">Bridge 核心</button>，再看 <button type="button" class="act" style="font-size:15px;margin:0" data-id="catalog">ArchiveCatalog</button>，它们分别是两个子系统的中枢。</p>`
  $('#archNote').querySelectorAll('[data-id]').forEach(b => b.onclick = () => selectNode(b.dataset.id))
}

/* ---------------- scenario story ---------------- */
const story = { sc: SCENARIOS[0], i: -1, timer: null }
function renderStory() {
  const box = $('#story')
  box.style.setProperty('--c', GROUPS[story.sc.g].c)
  const steps = story.sc.steps
  box.innerHTML = `
    <div class="note-kicker" style="color:var(--ink-3)">场景回放</div>
    <h4>沿着一次真实调用走一遍</h4>
    <div class="story-tabs">${SCENARIOS.map(s => `<button type="button" data-id="${s.id}" class="${s === story.sc ? 'on' : ''}" style="--c:${GROUPS[s.g].c}">${esc(s.name)}</button>`).join('')}</div>
    <ol class="story-steps">${steps.map((st, i) => `
      <li class="${i < story.i ? 'done' : i === story.i ? 'cur' : ''}">
        <button type="button" class="head" data-i="${i}"><span>${String(i + 1).padStart(2, '0')}</span>${esc(st.title)}</button>
        ${i === story.i ? `<div class="body"><p>${esc(st.text)}</p>${st.code ? `<pre><code>${esc(st.code)}</code></pre>` : ''}</div>` : ''}
      </li>`).join('')}</ol>
    <div class="story-ctl">
      <button type="button" id="stPrev" ${story.i <= 0 ? 'disabled' : ''}>← 上一步</button>
      <button type="button" class="primary" id="stNext" ${story.i >= steps.length - 1 ? 'disabled' : ''}>${story.i < 0 ? '开始回放 →' : '下一步 →'}</button>
      <button type="button" id="stAuto">${story.timer ? '暂停' : '自动播放'}</button>
      ${story.i >= 0 ? '<button type="button" id="stReset">退出回放</button>' : ''}
    </div>`
  box.querySelectorAll('.story-tabs button').forEach(b => b.onclick = () => {
    stopAuto(); story.sc = SCENARIOS.find(s => s.id === b.dataset.id); goStep(0)
  })
  box.querySelectorAll('.story-steps .head').forEach(b => b.onclick = () => { stopAuto(); goStep(+b.dataset.i) })
  $('#stPrev').onclick = () => { stopAuto(); goStep(story.i - 1) }
  $('#stNext').onclick = () => { stopAuto(); goStep(story.i + 1) }
  $('#stAuto').onclick = () => {
    if (story.timer) { stopAuto(); renderStory(); return }
    if (story.i >= steps.length - 1) story.i = -1
    story.timer = setInterval(() => {
      if (story.i < story.sc.steps.length - 1) goStep(story.i + 1)
      else { stopAuto(); renderStory() }
    }, 3400)
    goStep(story.i + 1)
  }
  const r = $('#stReset'); if (r) r.onclick = () => { stopAuto(); resetStory(); restoreHighlight() }
}
function stopAuto() { clearInterval(story.timer); story.timer = null }
function resetStory() { story.i = -1; arch.hot = null; if (arch.dots) arch.dots.innerHTML = ''; renderStory() }
function goStep(i) {
  const sc = story.sc
  if (i < 0 || i >= sc.steps.length) return
  story.i = i
  const st = sc.steps[i], c = GROUPS[sc.g].c
  renderStory()
  arch.hot = { nodes: new Set(st.nodes), edges: new Set(st.edges.map(([a, b]) => edgeKey(a, b))), group: sc.g }
  highlight(arch.hot, sc.g)
  arch.dots.innerHTML = ''
  st.edges.forEach(([a, b, rev], k) => {
    if (!document.getElementById(edgeKey(a, b))) return
    for (let j = 0; j < 2; j++) {
      const begin = `${k * 0.25 + j * 0.8}s`
      const dot = el('circle', { r: 4.2, class: 'flow-dot', style: `--c:${c}`, visibility: 'hidden' }, arch.dots)
      el('set', { attributeName: 'visibility', to: 'visible', begin }, dot)
      const am = el('animateMotion', { dur: '1.6s', repeatCount: 'indefinite', begin, ...(rev ? { keyPoints: '1;0', keyTimes: '0;1', calcMode: 'linear' } : {}) }, dot)
      el('mpath', { href: `#${edgeKey(a, b)}` }, am)
    }
  })
  if (st.nodes.length) selectNode(st.nodes[st.nodes.length - 1])
}

/* ------------------------------------------------------------------ */
/* 05 Route resolver (inline sentence)                                 */
/* ------------------------------------------------------------------ */
const route = {
  grants: { claude: ['demo', 'web'], codex: ['demo'], hermes: ['demo', 'ops'], telegram: ['ops'] },
  routes: [{ project: 'demo', principal: 'claude', target: 'codex' }, { project: 'demo', target: 'hermes' }, { project: 'ops', target: 'hermes' }],
  taskTargets: ['codex', 'hermes'],
}
function initRoute() {
  const ids = Object.keys(route.grants)
  const opts = (arr, none) => (none ? `<option value="">${none}</option>` : '') + arr.map(x => `<option>${x}</option>`).join('')
  $('#rPrin').innerHTML = opts(ids)
  $('#rProj').innerHTML = opts(['demo', 'web', 'ops'])
  $('#rExp').innerHTML = opts(ids, '省略')
  $('#rOv').innerHTML = opts(ids, '无')
  $('#rPrior').innerHTML = opts(ids)
  ;['rPrin', 'rProj', 'rOp', 'rExp', 'rOv', 'rRetry', 'rPrior'].forEach(id => $('#' + id).addEventListener('change', resolveRoute))
  resolveRoute()
}
function resolveRoute() {
  const p = $('#rPrin').value, proj = $('#rProj').value, exp = $('#rExp').value || undefined
  const ov = $('#rOv').value || undefined, retry = $('#rRetry').checked, prior = $('#rPrior').value, op = $('#rOp').value
  const can = (who, pr) => route.grants[who]?.includes(pr)
  const rows = []
  let target, err
  const push = (d, code, v, cls) => rows.push({ d, code, v, cls })
  if (!can(p, proj)) { push(`authorize(${p}, ${proj})`, '发起方必须被授予该项目', 'forbidden', 'fail'); err = `forbidden：${p} 没有项目 ${proj} 的授权` }
  else push(`authorize(${p}, ${proj})`, 'grants[principal] 包含 project', '通过', 'hit')
  if (!err) {
    const cfgP = route.routes.find(r => r.project === proj && r.principal === p)?.target
    const cfgD = route.routes.find(r => r.project === proj && !r.principal)?.target
    const chain = [
      ['显式目标', 'requested', exp],
      ['沿用重试键的首次目标', 'prior：同 sender + key 的旧记录', !exp && retry ? prior : undefined],
      ['身份级覆盖 harness_switch', 'route_overrides(project, principal).target', ov],
      ['身份级配置路由', 'routes[{project, principal}]', cfgP],
      ['项目默认路由', 'routes[{project}]', cfgD],
    ]
    for (const [d, code, v] of chain) {
      if (target) push(d, code, v ? `${v}（未采用）` : '—', 'skip')
      else if (v) { target = v; push(d, code, v, 'hit') }
      else push(d, code, '—', 'skip')
    }
    if (!target) { push('没有可用目标', '五级全部为空', 'error', 'fail'); err = 'no target or default route' }
    else if (!can(target, proj)) { push(`authorize(${target}, ${proj})`, '解析结果必须同样属于该项目', 'forbidden', 'fail'); err = `forbidden：${target} 不在项目 ${proj} 中` }
    else {
      push(`authorize(${target}, ${proj})`, '解析后再次校验目标', '通过', 'hit')
      if (op === 'delegate') {
        if (route.taskTargets.includes(target)) push('taskTargets.has(target)', '目标必须可执行', '通过', 'hit')
        else { push('taskTargets.has(target)', '目标必须可执行', '不可执行', 'fail'); err = 'target does not support delegation' }
      }
    }
  }
  $('#routeChain').innerHTML = rows.map((r, i) => `<li class="${r.cls}"><span class="k">${String(i + 1).padStart(2, '0')}</span><span class="d">${esc(r.d)}<small>${esc(r.code)}</small></span><span class="v">${esc(r.v)}</span></li>`).join('')
  const v = $('#routeVerdict')
  v.className = 'verdict ' + (err ? 'err' : 'ok')
  v.textContent = err ? `✗ ${err}` : `✓ ${op === 'send' ? '消息投递给' : '任务入队到'} ${target}`
}

/* ------------------------------------------------------------------ */
/* 06 Idempotency & CAS demos                                          */
/* ------------------------------------------------------------------ */
const sim = { rows: [], mem: null, log: [], memLog: [] }
const shortId = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(16).slice(2) + '00000000').slice(0, 8)
function renderSimRows() {
  const head = '<tr><th>seq</th><th>id</th><th>conversation</th><th>recipient</th><th>request_key</th><th>body</th></tr>'
  const body = sim.rows.length ? sim.rows.map(r => `<tr class="${r.flash ? 'flash' : ''}"><td>${r.seq}</td><td>${r.id}</td><td>${r.conv}</td><td>${esc(r.recipient)}</td><td>${esc(r.key)}</td><td>${esc(r.body)}</td></tr>`).join('')
    : '<tr><td colspan="6" style="color:var(--ink-3)">messages 表为空。先发送一次，再用同一个 key 重发；然后改掉正文再发一次，看看冲突怎么处理。</td></tr>'
  sim.rows.forEach(r => r.flash = false)
  $('#simRows').innerHTML = head + body
  $('#simLog').innerHTML = sim.log.slice(-4).map(l => `<div class="${l.cls}">${esc(l.t)}</div>`).join('')
  $('#memLog').innerHTML = (sim.mem ? `<div>当前行：(demo, schema) value="${esc(sim.mem.value)}" author=claude version=${sim.mem.version}</div>` : '<div>memory 表为空。先用 expectedVersion = 0 创建，再用当前版本号更新；用过期的版本号试试会怎样。</div>') +
    sim.memLog.slice(-3).map(l => `<div class="${l.cls}">${esc(l.t)}</div>`).join('')
}
function initSim() {
  $('#sSend').onclick = () => {
    const recipient = $('#sRec').value, body = $('#sBody').value, key = $('#sKey').value
    if (!body.trim() || !key.trim()) { sim.log.push({ cls: 'err', t: '→ Error: invalid text length' }); return renderSimRows() }
    const reqBody = JSON.stringify(['demo', recipient, body, null])
    const ex = sim.rows.find(r => r.key === key)
    if (!ex) {
      const row = { seq: sim.rows.length + 1, id: shortId(), conv: shortId(), recipient, body, key, reqBody, flash: true }
      sim.rows.push(row)
      sim.log.push({ cls: 'ok', t: `→ INSERT 成功，新消息 id=${row.id}` })
    } else if (ex.reqBody === reqBody) {
      sim.log.push({ cls: 'same', t: `→ ON CONFLICT DO NOTHING；request_body 相同，返回原消息 id=${ex.id}，没有新增行` })
    } else {
      sim.log.push({ cls: 'err', t: '→ ON CONFLICT DO NOTHING；request_body 不同 → Error: idempotency conflict' })
    }
    renderSimRows()
  }
  $('#sReset').onclick = () => { sim.rows = []; sim.log = []; sim.mem = null; sim.memLog = []; renderSimRows() }
  $('#mPut').onclick = () => {
    const v = Number($('#mVer').value), value = $('#mVal').value
    if (!Number.isSafeInteger(v) || v < 0) sim.memLog.push({ cls: 'err', t: '→ Error: invalid expected version' })
    else if (v === 0) {
      if (sim.mem) sim.memLog.push({ cls: 'err', t: '→ INSERT … ON CONFLICT DO NOTHING 没有返回行 → Error: memory version conflict' })
      else { sim.mem = { value, version: 1 }; sim.memLog.push({ cls: 'ok', t: '→ 创建成功，version = 1' }); $('#mVer').value = '1' }
    } else if (sim.mem && sim.mem.version === v) {
      sim.mem = { value, version: v + 1 }; sim.memLog.push({ cls: 'ok', t: `→ UPDATE … WHERE version = ${v} 命中，version = ${v + 1}` })
    } else sim.memLog.push({ cls: 'err', t: `→ UPDATE … WHERE version = ${v} 未命中（当前为 ${sim.mem?.version ?? '不存在'}）→ Error: memory version conflict` })
    renderSimRows()
  }
  renderSimRows()
}

/* ------------------------------------------------------------------ */
/* State machines                                                       */
/* ------------------------------------------------------------------ */
function renderSM(cfg, mountId, noteId, simId, intro) {
  const { states, trans, vb, start } = cfg
  const svg = el('svg', { viewBox: vb })
  const defs = el('defs', {}, svg)
  const m = el('marker', { id: `${mountId}-a`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto' }, defs)
  el('path', { d: 'M0,0 L10,5 L0,10 z', style: 'fill:var(--ink-3)' }, m)
  const sById = Object.fromEntries(states.map(s => [s.id, s]))
  const W = 132, Hh = 42
  const center = s => ({ x: s.x + W / 2, y: s.y + Hh / 2 })
  const border = (s, to) => {
    const c = center(s), dx = to.x - c.x, dy = to.y - c.y
    const k = Math.min(dx ? (W / 2) / Math.abs(dx) : Infinity, dy ? (Hh / 2) / Math.abs(dy) : Infinity)
    return { x: c.x + dx * k, y: c.y + dy * k }
  }
  const tg = el('g', {}, svg)
  trans.forEach((t, i) => {
    const g = el('g', { class: 'tr' }, tg)
    const a = sById[t.from], b = sById[t.to]
    let d, lx, ly
    if (t.from === t.to) {
      const c = center(a)
      d = `M${c.x - 26},${a.y} C${c.x - 40},${a.y - 46} ${c.x + 40},${a.y - 46} ${c.x + 26},${a.y}`
      lx = c.x + (t.lx || 0); ly = a.y - 40
    } else {
      const ca = center(a), cb = center(b), bend = t.bend || 0
      const mx = (ca.x + cb.x) / 2, my = (ca.y + cb.y) / 2
      const nx = -(cb.y - ca.y), ny = cb.x - ca.x, len = Math.hypot(nx, ny) || 1
      const qx = mx + nx / len * bend, qy = my + ny / len * bend
      const p1 = border(a, { x: qx, y: qy }), p2 = border(b, { x: qx, y: qy })
      d = `M${p1.x},${p1.y} Q${qx},${qy} ${p2.x},${p2.y}`
      lx = (p1.x + 2 * qx + p2.x) / 4 + (t.lx || 0); ly = (p1.y + 2 * qy + p2.y) / 4 + (t.ly || 0)
    }
    el('path', { class: 'hit', d }, g)
    el('path', { d, 'marker-end': `url(#${mountId}-a)` }, g)
    const w = t.label.length * 6.4 + 10
    el('rect', { class: 'lbl-bg', x: lx - w / 2, y: ly - 9, width: w, height: 15, rx: 3 }, g)
    el('text', { x: lx, y: ly + 2, 'text-anchor': 'middle', text: t.label }, g)
    g.addEventListener('click', () => showTrans(i))
    t.elm = g
  })
  if (start) {
    const s = sById[start.to]
    el('circle', { cx: start.x, cy: start.y, r: 6, style: 'fill:var(--ink)' }, svg)
    el('path', { d: `M${start.x + 8},${start.y} L${s.x - 2},${s.y + Hh / 2}`, style: 'stroke:var(--ink);stroke-width:1.4;fill:none', 'marker-end': `url(#${mountId}-a)` }, svg)
  }
  states.forEach(s => {
    const g = el('g', { class: `st${s.term ? ' term' : ''}`, style: `--c:${s.c}` }, svg)
    el('rect', { x: s.x, y: s.y, width: W, height: Hh, rx: s.term ? 21 : 8 }, g)
    el('text', { x: s.x + W / 2, y: s.y + Hh / 2 + 4.5, 'text-anchor': 'middle', text: s.id }, g)
    g.addEventListener('click', () => showState(s.id))
    s.elm = g
  })
  $('#' + mountId).appendChild(svg)

  const log = []
  const note = $('#' + noteId), simBox = $('#' + simId)
  function renderSim(stateId) {
    const out = trans.map((t, i) => [t, i]).filter(([t]) => t.from === stateId)
    simBox.innerHTML = `<div class="note-kicker">模拟</div><h4 style="font-family:var(--mono);font-size:18px">当前：${stateId ?? '—'}</h4>
      ${stateId ? (out.length ? `<p>可以走的迁移（图中绿色虚线）：</p><div class="sim-actions">${out.map(([t, i]) => `<button type="button" data-i="${i}">${esc(t.label)} → ${t.to}</button>`).join('')}</div>` : '<p>已到达终态，没有出边。</p>') : ''}
      <div class="sim-actions"><button type="button" class="quiet" data-reset="1">${stateId ? '重新开始' : `从 ${cfg.initial} 开始模拟`}</button></div>
      <div class="sim-log">${log.length ? log.map(esc).join('<br>') : ''}</div>`
    simBox.querySelectorAll('[data-i]').forEach(b => b.onclick = () => {
      const t = trans[+b.dataset.i]
      log.push(`${t.from} ─${t.label}→ ${t.to}`)
      showState(t.to, true)
      t.elm.classList.add('on')
    })
    simBox.querySelector('[data-reset]').onclick = () => { log.length = 0; showState(cfg.initial, true) }
  }
  function mark(stateId) {
    states.forEach(s => s.elm.classList.toggle('on', s.id === stateId))
    trans.forEach(t => { t.elm.classList.remove('on'); t.elm.classList.toggle('avail', !!stateId && t.from === stateId) })
  }
  function showState(id, fromSim) {
    const s = sById[id]
    mark(id)
    note.style.setProperty('--c', s.c)
    note.innerHTML = `<div class="note-kicker">状态${s.term ? ' · 终态' : ''}</div><h4 style="font-family:var(--mono)">${s.id}</h4><p>${s.desc}</p>`
    if (!fromSim) log.length = 0
    renderSim(id)
  }
  function showTrans(i) {
    const t = trans[i]
    trans.forEach((x, j) => { x.elm.classList.toggle('on', j === i); x.elm.classList.remove('avail') })
    states.forEach(s => s.elm.classList.toggle('on', s.id === t.from || s.id === t.to))
    note.style.setProperty('--c', 'var(--accent)')
    note.innerHTML = `<div class="note-kicker">迁移</div><h4 style="font-family:var(--mono);font-size:18px">${t.from} → ${t.to}</h4>
      <p><strong>${esc(t.label)}</strong>：${t.desc}</p>${t.code ? `<pre><code>${esc(t.code)}</code></pre>` : ''}`
  }
  note.innerHTML = intro
  renderSim(null)
}

/* ------------------------------------------------------------------ */
/* Timelines                                                            */
/* ------------------------------------------------------------------ */
function renderTimeline(listId, detailId, stages, color) {
  const list = $('#' + listId)
  list.style.setProperty('--c', color)
  list.innerHTML = stages.map((s, i) => `<li data-i="${i}" tabindex="0"><small>${String(i + 1).padStart(2, '0')}</small><b>${esc(s.t)}</b><small>${esc(s.s)}</small></li>`).join('')
  const show = i => {
    list.querySelectorAll('li').forEach(x => x.classList.toggle('on', +x.dataset.i === i))
    $('#' + detailId).innerHTML = `<h4>${stages[i].t}</h4>${stages[i].d}`
  }
  list.querySelectorAll('li').forEach(x => {
    x.onclick = () => show(+x.dataset.i)
    x.onkeydown = e => { if (e.key === 'Enter') show(+x.dataset.i) }
  })
  show(0)
}

/* ------------------------------------------------------------------ */
/* Presets, verification table, schema, tools, deploy                   */
/* ------------------------------------------------------------------ */
const PRESETS = ['claude-code', 'codex', 'hermes', 'pi', 'grok-build', 'opencode', 'deepseek-harness', 'cursor', 'codebuddy', 'gemini', 'qwen', 'goose', 'cline', 'kimi', 'crush', 'zcode', 'vibe', 'openclaw', 'jcode', 'muse-code', 'omp', 'command-code', 'reasonix', 'nanobot', 'minimax-code', 'fx', 'kiro-crew', 'devin', 'stepcode', 'mimocode', 'prime-agent', 'kigi', 'craft-agents', 'atomcode', 'ocr', 'miniq', 'codely', 'empryo', 'paimon', 'ante']
const VERIFIED = new Set(['claude-code', 'codex', 'hermes', 'pi', 'grok-build'])
function renderPresets() {
  $('#presetList').innerHTML = PRESETS.map(p => VERIFIED.has(p) ? `<b>${p}</b>` : p).join(' · ') +
    '<br><span style="color:var(--ink-2)">独立 Worker 脚本：</span>' +
    ['xai-api', 'grok-app', 'pi-desktop', 'aioncore', 'alma', 'astrbot', 'dsbot', 'hanako', 'openchamber', 'openmausbot', 'orca', 'paseo', 'penguin', 'qwenpaw', 'shelley', 't3code'].map(p => `${p}-worker`).join(' · ')
  $('#verifiedTable').innerHTML = '<tr><th>目标</th><th>调用方式</th><th>作为 Worker</th><th>作为 MCP 客户端</th></tr>' + [
    ['Claude Code', 'claude-code 预设', 'CLI 2.1.332 通过 Worker 完成任务，结果已持久化', 'stdio MCP 查收件箱并回复，消息关联已验证'],
    ['Codex CLI', 'codex 预设', 'CLI 0.169.0-alpha.11.1，结果已持久化', '与 Claude Code 在同一会话里往返'],
    ['Hermes Agent', 'hermes 预设', '0.18.2 + 本地流式模型 fixture', '模型发起 MCP send，投递到对端收件箱并拿到工具结果'],
    ['Pi', 'pi 预设', 'Pi CLI 1.7.0 + 本地模型 fixture', '握手成功并发现 11 个工具；持久化回复已验证'],
    ['Grok Build', 'grok-build 预设 / ACP', '1.0.92，预设和 ACP 两种方式都通过', '模型发起 MCP send 并拿到工具结果'],
    ['Grok API (xAI)', 'xai-api-worker.ts', '离线 Chat Completions fixture；真实调用待 API Key', '无（纯请求 / 响应 API）'],
  ].map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')
}
function renderSchema() {
  $('#schemaList').innerHTML = TABLES.map(t => `<section style="--c:${t.c}">
    <h4>${t.id}</h4>
    <div class="cols">${t.cols.map(([c, k]) => k === 'pk' ? `<u>${c}</u>` : k === 'uniq' ? `${c}<sup>uq</sup>` : c).join(' · ')}</div>
    <p>${esc(t.desc)}</p>
    <ul>${t.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>
  </section>`).join('')
}
function renderTools() {
  const desc = {
    core: '始终注册。覆盖目标发现、默认路由切换、消息收发与确认、共享记忆，以及任务委派、查询与取消。',
    v1: '配置了 archive 后注册。使用基于偏移的游标分页导出，离线列出、读取和搜索 archive.json 归档。',
    v2: '配置了 archive 后注册。作业驱动的流式导出，可以续传，只读取已发布的修订，并能生成可移植快照。',
  }
  $('#toolList').innerHTML = Object.entries(TG).map(([g, [name, c]]) => {
    const list = TOOLS.filter(t => t.g === g)
    return `<div class="toolgroup"><h4 style="color:${c}">${name}<small>${list.length} 个工具</small></h4><p class="gdesc">${desc[g]}</p>
      <div class="toollist">${list.map(t => `<div><span class="nm">${t.n}</span>${t.r ? '<span class="ro">只读</span>' : '<span class="wr">写入</span>'}<div class="ds">${esc(t.d)}</div><div class="in">{ ${esc(t.i)} }</div></div>`).join('')}</div></div>`
  }).join('')
}
function renderDeploy() {
  const svg = el('svg', { viewBox: '0 0 830 340' })
  el('rect', { x: 250, y: 150, width: 330, height: 56, rx: 10, style: 'fill:var(--paper);stroke:var(--store);stroke-width:1.8' }, svg)
  el('text', { x: 415, y: 174, 'text-anchor': 'middle', style: 'font:700 14px var(--mono);fill:var(--ink)', text: 'bridge.sqlite  (WAL)' }, svg)
  el('text', { x: 415, y: 193, 'text-anchor': 'middle', style: 'font:11.5px var(--sans);fill:var(--ink-3)', text: '共享状态 · busy_timeout 5s · BEGIN IMMEDIATE 迁移' }, svg)
  el('rect', { x: 620, y: 150, width: 190, height: 56, rx: 10, style: 'fill:var(--paper);stroke:var(--arch);stroke-width:1.4;stroke-dasharray:5 4' }, svg)
  el('text', { x: 715, y: 174, 'text-anchor': 'middle', style: 'font:700 12.5px var(--mono);fill:var(--ink)', text: 'archive/  (0700)' }, svg)
  el('text', { x: 715, y: 193, 'text-anchor': 'middle', style: 'font:11px var(--sans);fill:var(--ink-3)', text: 'v1 文件 · catalog · chunks' }, svg)
  PROCS.forEach(p => {
    const cx = p.x + 85, top = p.y < 150
    el('path', { d: `M${cx},${top ? p.y + 52 : p.y} L${Math.max(270, Math.min(560, cx))},${top ? 150 : 206}`, style: 'stroke:var(--line);stroke-width:1.5;fill:none' }, svg)
  })
  ;['serve', 'cli'].forEach(id => {
    const p = PROCS.find(x => x.id === id), cx = p.x + 85
    el('path', { d: `M${cx + 40},${p.y < 150 ? p.y + 52 : p.y} L700,${p.y < 150 ? 150 : 206}`, style: 'stroke:var(--arch);stroke-width:1.2;fill:none;stroke-dasharray:4 4;opacity:.7' }, svg)
  })
  PROCS.forEach(p => {
    const g = el('g', { class: 'proc', style: `--c:${p.c}` }, svg)
    el('rect', { x: p.x, y: p.y, width: 170, height: 52, rx: 8 }, g)
    el('text', { class: 'a', x: p.x + 12, y: p.y + 22, text: p.t }, g)
    el('text', { class: 'b', x: p.x + 12, y: p.y + 40, text: p.s }, g)
    g.addEventListener('click', () => showProc(p.id))
    p.elm = g
  })
  $('#deployDiagram').appendChild(svg)
  showProc('mcp-a')
}
function showProc(id) {
  const p = PROCS.find(x => x.id === id)
  PROCS.forEach(x => x.elm.classList.toggle('on', x.id === id))
  $('#deployNote').innerHTML = `<p style="margin:0 0 4px"><strong style="font-family:var(--mono)">${esc(p.t)}</strong>　${esc(p.d)}</p><pre style="margin-top:8px"><code>${esc(p.cmd)}</code></pre>`
}

/* ------------------------------------------------------------------ */
renderHero()
renderArch(); archNoteIntro(); renderStory()
initRoute(); initSim()
renderSM(TASK_SM, 'taskSM', 'taskNote', 'taskSim',
  `<div class="note-kicker">说明</div><h4>点击状态或迁移边</h4><p>状态和迁移的说明会显示在这里，迁移还会附上对应的 SQL 或代码条件。右侧可以从 <code>queued</code> 开始模拟一个任务的完整生命周期。</p>`)
renderSM(JOB_SM, 'jobSM', 'jobNote', 'jobSim',
  `<div class="note-kicker">说明</div><h4>点击状态或迁移边</h4><p><code>published</code> 和 <code>conflict</code> 是终态。<code>cancelled</code> 和 <code>failed</code> 会保留检查点，作业所有者可以 resume 重试。右侧可以从 <code>staging</code> 开始模拟。</p>`)
renderTimeline('execLine', 'execDetail', EXEC_STAGES, 'var(--task)')
renderTimeline('storeLine', 'storeDetail', STORE_STAGES, 'var(--arch)')
renderPresets(); renderSchema(); renderTools(); renderDeploy()
