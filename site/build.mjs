// Build the static website into site/dist/.
//
// - Copies the hand-written pages (landing page, styles, scripts).
// - Renders docs/TECHNICAL_DESIGN.md into design.html, so the published page always matches the doc.
// - Copies Mermaid for client-side diagram rendering.
//
// The two build tools are pinned and installed outside the project's pnpm lockfile:
//   npm install --no-save --no-package-lock --prefix site/.tools marked@15.0.12 mermaid@11.17.2
//   node site/build.mjs
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const siteDir = dirname(fileURLToPath(import.meta.url))
const repoDir = dirname(siteDir)
const toolsDir = process.env.SITE_TOOLS_DIR ?? join(siteDir, '.tools')
const outDir = join(siteDir, 'dist')
const STATIC = ['index.html', 'styles.css', 'app.js', 'data.js', 'design.css', 'design.js']
const REPO = 'https://github.com/LofiSu/bridge-anything/blob/main/'

const mermaidFile = join(toolsDir, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js')
const require = createRequire(join(toolsDir, 'noop.js'))
let Marked
try {
  ;({ Marked } = require('marked'))
} catch {
  Marked = undefined
}
if (!Marked || !existsSync(mermaidFile)) {
  console.error(`Build tools not found in ${toolsDir}. Install them first:\n` +
    '  npm install --no-save --no-package-lock --prefix site/.tools marked@15.0.12 mermaid@11.17.2')
  process.exit(1)
}

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
// GitHub-style heading anchors, so links like TECHNICAL_DESIGN.md#11-历史导出与归档 work on both sites.
const slug = t => t.toLowerCase().trim().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')

const toc = []
const marked = new Marked({
  renderer: {
    heading({ tokens, depth, text }) {
      const id = slug(text)
      const inner = this.parser.parseInline(tokens)
      if (depth === 2) toc.push({ id, text: inner.replace(/<[^>]+>/g, '') })
      return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${inner}</h${depth}>\n`
    },
    code({ text, lang }) {
      if (lang === 'mermaid') return `<figure class="diagram"><pre class="mermaid">${esc(text)}</pre></figure>\n`
      return `<pre><code${lang ? ` class="lang-${esc(lang)}"` : ''}>${esc(text)}</code></pre>\n`
    },
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens)
      // Sibling docs such as PLATFORMS.md point at the repository copy.
      const target = /^[A-Z_]+\.md$/.test(href) ? REPO + 'docs/' + href : href
      const external = /^https?:/.test(target)
      return `<a href="${esc(target)}"${title ? ` title="${esc(title)}"` : ''}${external ? ' target="_blank" rel="noopener"' : ''}>${inner}</a>`
    },
  },
})

const md = readFileSync(join(repoDir, 'docs', 'TECHNICAL_DESIGN.md'), 'utf8')
const body = marked.parse(md)
  .replace(/<table>/g, '<div class="table-wrap"><table>')
  .replace(/<\/table>/g, '</table></div>')
const tocHtml = toc.filter(t => /^\d/.test(t.text)).map(t => `<a href="#${t.id}">${esc(t.text)}</a>`).join('\n      ')
const diagrams = (md.match(/```mermaid\n/g) ?? []).length

const designHtml = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Bridge Anything 技术方案</title>
<meta name="description" content="用直白的话讲清楚 Bridge Anything 的架构与技术方案：通信、委派、记忆、路由、安全、数据存储、历史导出与归档，以及 grok-export-tool 的实现。">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 32 32%22%3E%3Cpath d=%22M4 22 C10 8 22 8 28 22%22 fill=%22none%22 stroke=%22%232f5bea%22 stroke-width=%223%22 stroke-linecap=%22round%22/%3E%3Cpath d=%22M4 22 H28%22 stroke=%22%2315171c%22 stroke-width=%223%22 stroke-linecap=%22round%22/%3E%3C/svg%3E">
<link rel="stylesheet" href="styles.css">
<link rel="stylesheet" href="design.css">
</head>
<body class="design-page">
<div class="progress" id="progress"></div>
<header class="topbar" id="topbar">
  <a class="brand" href="index.html">
    <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M4 22 C10 8 22 8 28 22" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round"/><path d="M4 22 H28" stroke="var(--ink)" stroke-width="2.6" stroke-linecap="round"/><path d="M11 22 V14 M16 22 V11 M21 22 V14" stroke="var(--ink-3)" stroke-width="1.6"/></svg>
    Bridge Anything
  </a>
  <nav class="topnav">
    <a href="index.html">架构详解</a>
    <a href="design.html" class="active">技术方案</a>
  </nav>
  <div class="tools-link">
    <a class="repo-link" href="https://github.com/LofiSu/bridge-anything" target="_blank" rel="noopener" aria-label="GitHub 仓库 LofiSu/bridge-anything">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>
      <span>LofiSu/bridge-anything</span> ↗
    </a>
  </div>
</header>
<div class="design-layout">
  <aside class="design-toc" aria-label="目录">
    <div class="toc-title">目录</div>
      ${tocHtml}
    <a class="toc-src" href="${REPO}docs/TECHNICAL_DESIGN.md" target="_blank" rel="noopener">在 GitHub 上查看原文 ↗</a>
  </aside>
  <article class="design-doc">
${body}
  </article>
</div>
<script src="vendor/mermaid.min.js"></script>
<script src="design.js"></script>
</body>
</html>
`

rmSync(outDir, { recursive: true, force: true })
mkdirSync(join(outDir, 'vendor'), { recursive: true })
for (const file of STATIC) copyFileSync(join(siteDir, file), join(outDir, file))
copyFileSync(mermaidFile, join(outDir, 'vendor', 'mermaid.min.js'))
writeFileSync(join(outDir, 'design.html'), designHtml)
// Serve files as-is; without this, GitHub Pages runs Jekyll over the output.
writeFileSync(join(outDir, '.nojekyll'), '')
console.log(`site/dist: ${STATIC.length + 2} files, design.html with ${toc.length} sections and ${diagrams} diagrams`)
