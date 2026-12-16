// Is a newer build of the app online than the one running? The host lets a
// browser reuse index.html for ten minutes, so a link just shared can open in
// the build from before: a source added since is then unknown and dropped.

const entryOf = (html: string): string | undefined => /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1]

/** Reloads the page, on the address it was opened with, when the site has a
 *  newer build. Once per address a session. False when this build is the latest. */
export async function reloadIntoNewerBuild(openedWith: string): Promise<boolean> {
  if (import.meta.env.DEV || !/^https?:$/.test(window.location.protocol)) return false
  const running = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src")
  const key = "newer-build-tried"
  try {
    if (!running || sessionStorage.getItem(key) === openedWith) return false
    // no-cache asks the server, and refreshes the browser's copy for the reload.
    const r = await fetch(import.meta.env.BASE_URL, { cache: "no-cache" })
    const latest = r.ok ? entryOf(await r.text()) : undefined
    if (!latest || latest === running) return false
    sessionStorage.setItem(key, openedWith)
  } catch { return false }
  window.history.replaceState(window.history.state, "", openedWith)
  window.location.reload()
  return true
}
