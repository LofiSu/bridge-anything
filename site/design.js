/* Technical design page: Mermaid rendering that follows the system colour scheme, progress bar and TOC highlight. */
const darkQuery = matchMedia('(prefers-color-scheme: dark)')
const diagrams = [...document.querySelectorAll('pre.mermaid')]
diagrams.forEach(el => { el.dataset.source = el.textContent })

function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() }

async function renderDiagrams() {
  const dark = darkQuery.matches
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    fontFamily: css('--sans'),
    flowchart: { htmlLabels: true, curve: 'basis', padding: 12 },
    sequence: { mirrorActors: false, messageAlign: 'center' },
    themeVariables: {
      darkMode: dark,
      background: css('--paper'),
      fontSize: '14px',
      primaryColor: dark ? '#1b2030' : '#ffffff',
      primaryTextColor: css('--ink'),
      primaryBorderColor: dark ? '#4a5470' : '#9aa3b8',
      secondaryColor: dark ? '#181b21' : '#efede6',
      tertiaryColor: dark ? '#14171d' : '#f3f1ea',
      lineColor: css('--ink-3'),
      textColor: css('--ink'),
      clusterBkg: dark ? '#14171d' : '#f3f1ea',
      clusterBorder: css('--line'),
      edgeLabelBackground: css('--paper'),
      noteBkgColor: dark ? '#2a2614' : '#fbf3d5',
      noteTextColor: css('--ink'),
      noteBorderColor: dark ? '#6b5d22' : '#d9c37a',
      actorBkg: dark ? '#1b2030' : '#ffffff',
      actorBorder: css('--accent'),
      actorTextColor: css('--ink'),
      signalColor: css('--ink-2'),
      signalTextColor: css('--ink'),
      labelBoxBkgColor: css('--paper'),
      labelBoxBorderColor: css('--line'),
      loopTextColor: css('--ink-2'),
      activationBkgColor: dark ? '#26304a' : '#e6ecff',
      sequenceNumberColor: dark ? '#101216' : '#ffffff',
    },
  })
  for (const [i, el] of diagrams.entries()) {
    try {
      const { svg } = await mermaid.render(`diagram-${i}-${dark ? 'd' : 'l'}`, el.dataset.source)
      el.innerHTML = svg
      el.dataset.processed = 'true'
      const drawn = el.querySelector('svg')
      if (drawn) drawn.dataset.natural = parseFloat(drawn.style.maxWidth) || 0
    } catch (err) {
      el.textContent = el.dataset.source
      el.dataset.processed = 'true'
      console.error('Mermaid render failed for diagram', i + 1, err)
    }
  }
}
/* On phone-width screens, keep wide diagrams readable: draw them at ~65% of natural size and let the figure scroll sideways.
   Wider screens keep the default fit-to-column sizing. */
function fitDiagrams() {
  for (const el of diagrams) {
    const svg = el.querySelector('svg'), fig = el.parentElement
    const natural = Number(svg?.dataset.natural)
    if (!svg || !natural) continue
    const scrolls = innerWidth <= 760 && natural * 0.6 > fig.clientWidth
    fig.classList.toggle('scrolls', scrolls)
    svg.style.width = scrolls ? `${Math.round(natural * 0.65)}px` : ''
    svg.style.maxWidth = scrolls ? 'none' : `${natural}px`
    // The <pre> is the element that scrolls (base pre styles give it overflow-x: auto).
    // Mermaid centres its layout, so the left edge is often blank; open on the middle of the diagram.
    el.scrollLeft = scrolls ? Math.max(0, (el.scrollWidth - el.clientWidth) / 2) : 0
  }
}
let resizeTimer
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(fitDiagrams, 150) })
renderDiagrams().then(fitDiagrams)
darkQuery.addEventListener('change', () => renderDiagrams().then(fitDiagrams))

/* progress bar, top bar border, TOC highlight */
const tocLinks = [...document.querySelectorAll('.design-toc a[href^="#"]')]
const targets = tocLinks.map(a => document.getElementById(decodeURIComponent(a.getAttribute('href').slice(1))))
function onScroll() {
  const max = document.documentElement.scrollHeight - innerHeight
  document.getElementById('progress').style.width = `${Math.min(100, (scrollY / Math.max(1, max)) * 100)}%`
  document.getElementById('topbar').classList.toggle('scrolled', scrollY > 8)
  let idx = -1
  targets.forEach((t, i) => { if (t && t.getBoundingClientRect().top < 140) idx = i })
  tocLinks.forEach((a, i) => a.classList.toggle('active', i === idx))
}
addEventListener('scroll', onScroll, { passive: true })
onScroll()
