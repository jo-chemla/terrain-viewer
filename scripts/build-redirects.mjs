#!/usr/bin/env node
// Redirect pages for addresses that moved. The site is a static export on
// GitHub Pages, which has no server-side redirects, so an old address gets a
// small index.html with a meta refresh and a canonical link to the new one
// (Google reads both as a redirect). Run after editing the map below:
//
//   node scripts/build-redirects.mjs          writes the pages
//   node scripts/build-redirects.mjs --check  fails if a page is missing or a target no longer exists
//
// The written pages are tracked: docs/public/<old>/index.html for docs
// addresses (served at /docs/<old>/), public/<old>/index.html for addresses
// at the site root. Every target must be a page of docs/content/docs.
// Addresses Search Console reports as 404 go here; see
// docs/content/docs/dev/indexing-and-seo.mdx#moved-pages-and-redirects.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ORIGIN = 'https://terrain-viewer.iconem.com'

// Docs pages, old slug → current slug (both relative to /docs/), from the
// renames in `git log --diff-filter=DR -- docs/content/docs`.
const DOCS = {
  'features/basemaps-and-historical': 'features/historical-imagery',
  'features/projects': 'features/advanced/projects',
  'features/settings': 'features/advanced/settings',
  'features/open-in': 'features/advanced/open-in',
  'features/frescoes-and-artifacts': 'features/advanced/frescoes-and-artifacts',
  'features/streaming-settings': 'features/advanced/streaming-settings',
  'features/derived-terrain': 'features/ndsm-and-comparison',
  'features/equations': 'dev/equations',
  'features/non-geo-relief-visualization': 'dev/non-geo-relief-visualization',
  'dev/desktop': 'features/advanced/desktop',
  'dev/shadow-benchmark': 'dev/shadow-renderers',
  'resources/slides': 'features/slide-decks',
  'resources/post-crisis-response': 'dev/post-crisis-response',
  'keyboard-shortcuts': 'features/keyboard-shortcuts',
  'tech-stack': 'dev/tech-stack',
}

// Addresses at the site root that Google crawled without the /docs prefix
// (the markdown copies of the pages carried root-relative links until
// 2026-12-01, see getLLMText in docs/src/lib/source.ts). Old path → current
// docs slug. Other such addresses fall to public/404.html, which sends a
// visitor on to /docs/<path>.
const ROOT = {
  'resources/related-work': 'resources/related-work',
  'dev/tile-service': 'dev/tile-service',
  'dev/layer-blend-modes': 'dev/layer-blend-modes',
  'features/mcp-server': 'features/mcp-server',
}

const pageExists = (slug) =>
  existsSync(join(root, 'docs/content/docs', slug + '.mdx')) ||
  existsSync(join(root, 'docs/content/docs', slug, 'index.mdx'))

const stub = (target) => {
  const href = `/docs/${target}/`
  return `<!doctype html>
<meta charset="utf-8">
<title>Moved</title>
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=${href}">
<link rel="canonical" href="${ORIGIN}${href}">
<p>This page moved: <a href="${href}">${ORIGIN}${href}</a></p>
`
}

const check = process.argv.includes('--check')
let bad = 0
const jobs = [
  ...Object.entries(DOCS).map(([from, to]) => [join(root, 'docs/public', from, 'index.html'), from, to, true]),
  ...Object.entries(ROOT).map(([from, to]) => [join(root, 'public', from, 'index.html'), from, to, false]),
]
for (const [file, from, to, isDocs] of jobs) {
  if (!pageExists(to)) {
    console.error(`target missing: ${to} (for ${from})`)
    bad++
    continue
  }
  if (isDocs && pageExists(from)) {
    console.error(`old address is a page again: ${from}; remove it from the map`)
    bad++
    continue
  }
  const html = stub(to)
  if (check) {
    // A Windows checkout (core.autocrlf) has the pages with CRLF endings.
    if (!existsSync(file) || readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== html) {
      console.error(`stale or missing: ${file}`)
      bad++
    }
    continue
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, html)
}
console.log(`${jobs.length} redirects${check ? ' checked' : ' written'}, ${bad} problem(s)`)
process.exit(bad ? 1 : 0)
