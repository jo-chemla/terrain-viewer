#!/usr/bin/env node
// Checks every internal link of the docs (MDX under docs/content/docs) against
// the pages and files that exist: root-relative links (/features/x, written
// without the /docs basePath, as the MDX does), links to the full address
// (https://terrain-viewer.iconem.com/docs/x) and /docs/x links. A link to an
// address with a redirect page (scripts/build-redirects.mjs) is reported too:
// it works, but should name the page itself.
//
//   node scripts/check-docs-links.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const content = join(root, 'docs/content/docs')

const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.mdx') ? [p] : []
  })

const pageExists = (slug) =>
  slug === '' ||
  existsSync(join(content, slug + '.mdx')) ||
  existsSync(join(content, slug, 'index.mdx'))
// Files the docs app serves from docs/public (screenshots, openapi.json,
// redirect pages) or generates (llms.txt, og images, content.md).
const screenshotsPulled = existsSync(join(root, 'docs/public/screenshots'))
const fileExists = (slug) => {
  // Root files of the app (public/), linked from the docs as /x.html.
  if (/^[^/]+\.html$/.test(slug)) return existsSync(join(root, 'public', slug))
  if (slug.startsWith('screenshots/') && !screenshotsPulled) return true
  if (/^(llms(-full)?\.txt|llms\.mdx\/|og\/|slides\/|api\/|stac\/)/.test(slug)) return true
  const p = join(root, 'docs/public', slug)
  return existsSync(p) && (statSync(p).isFile() || existsSync(join(p, 'index.html')))
}
const isRedirect = (slug) => {
  const p = join(root, 'docs/public', slug, 'index.html')
  return existsSync(p) && readFileSync(p, 'utf8').includes('This page moved')
}

let bad = 0
for (const file of walk(content)) {
  const lines = readFileSync(file, 'utf8').split('\n')
  let fence = false
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) fence = !fence
    if (fence) return
    const targets = [
      ...[...line.matchAll(/\]\((\/[^)\s]*)/g)].map((m) => m[1]),
      ...[...line.matchAll(/href=["'](\/[^"']*)["']/g)].map((m) => m[1]),
      ...[...line.matchAll(/https:\/\/(?:terrain-viewer|historical-satellite)\.iconem\.com(\/docs\/[^)\s"'`>]*)/g)].map((m) => m[1]),
    ]
    for (const t of targets) {
      if (t.startsWith('//')) continue
      let slug = decodeURI(t).replace(/[#?].*$/, '').replace(/[.,;:]+$/, '').replace(/^\/+|\/+$/g, '')
      if (slug.startsWith('docs/')) slug = slug.slice(5)
      else if (slug === 'docs') slug = ''
      else if (/^https?:/.test(t)) continue
      // App addresses written as /docs/… are in the slug already; others
      // starting with "/" and not a docs page are app routes only when the
      // link said /docs explicitly, so a bare /x is always a docs link here.
      const where = `${relative(root, file).replace(/\\/g, '/')}:${i + 1}`
      if (isRedirect(slug)) {
        console.log(`${where}  ${t}  (redirect page; link the page itself)`)
        bad++
      } else if (!pageExists(slug) && !fileExists(slug)) {
        console.log(`${where}  ${t}  (no such page)`)
        bad++
      }
    }
  })
}
console.log(`${bad} broken or redirected internal link(s)`)
process.exit(bad ? 1 : 0)
