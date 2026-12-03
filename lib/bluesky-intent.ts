// Bluesky's compose intent: https://bsky.app/intent/compose?text=… opens the
// signed-in user's composer prefilled, so posting a link needs no sign-in to
// this app and no permission at all. Only `text` is supported; Bluesky
// builds the link card itself from the target page's OpenGraph tags (for
// this static site, the site's or the mode's generic preview, never a saved
// view's own picture: that one takes the API post, lib/atproto-view.ts).
// No dependency, so the Share dialog imports it without the AT Protocol code.

export const BLUESKY_COMPOSE_URL = "https://bsky.app/intent/compose"
/** A post's length limit, in graphemes (the same as POST_MAX_GRAPHEMES). */
export const BLUESKY_MAX_GRAPHEMES = 300

function graphemes(text: string): string[] {
  // Not in every engine yet (Firefox before 125).
  if (typeof Intl.Segmenter !== "function") return Array.from(text)
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment)
}

/** The text of the post: `text`, then `separator`, then `url`, with `text`
 *  cut (ending in "…") so the whole fits in `max` graphemes and the address
 *  is never truncated. An address too long by itself is left whole: Bluesky's
 *  composer then shows the overflow to the user rather than a broken link. */
export function blueskyComposeText(text: string, url: string, opts: { separator?: string; max?: number } = {}): string {
  const max = opts.max ?? BLUESKY_MAX_GRAPHEMES
  const separator = opts.separator ?? "\n"
  const link = url.trim()
  const body = text.trim()
  if (!body) return link
  if (!link) return truncate(body, max)
  const budget = max - graphemes(link).length - graphemes(separator).length
  if (budget < 2) return link // not even one character and the ellipsis
  return `${truncate(body, budget)}${separator}${link}`
}

function truncate(text: string, max: number): string {
  const g = graphemes(text)
  if (g.length <= max) return text
  return `${g.slice(0, Math.max(0, max - 1)).join("").trimEnd()}…`
}

/** The intent's address, opening the composer on blueskyComposeText(). */
export function blueskyIntentUrl(text: string, url: string, opts?: { separator?: string; max?: number }): string {
  return `${BLUESKY_COMPOSE_URL}?text=${encodeURIComponent(blueskyComposeText(text, url, opts))}`
}
