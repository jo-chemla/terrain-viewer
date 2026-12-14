// What a view shows, in a few words: the label of the chip at the bottom of
// each view and of the timeline's "A: … / B: …" line.
//
// The names the catalogs give their items are "catalog · item · date"
// (lib/timeline-catalogs.ts register), and the chip added the view's date
// after them, so a Planet scene read "Planet Eyes on Heritage 2026 ·
// 20231219_071604_ssc12_u0002 · 2023-12-19 · 2023-12-19". The rule:
//
// - catalog or source title · date;
// - one date, written once; a range "start – end" when the dates differ;
// - an item id (one opaque token: no space, digits in it) only when it is
//   needed to tell two views apart (same title and same date in the views
//   shown) or when there is no date; a human title (words) stays;
// - the full name (title, every item part, the date) is the hover tooltip.
//
// Pure: no imports, tested in lib/view-source-label.test.ts.

/** A date as the names write it: a year, a month or a day. */
const ONE_DATE = "\\d{4}(?:-\\d{2}){0,2}"
const DATE_RE = new RegExp(`^${ONE_DATE}$`)
/** "1950-1965", "2023-01-02 – 2023-02-03", "2020/2021". */
const RANGE_RE = new RegExp(`^(${ONE_DATE})(?:\\s*[–—/]\\s*|-(?=\\d{4}$))(${ONE_DATE})$`)

/** The dates a name part writes (one, or a range's two ends), or null when
 *  it is not a date. */
export function datesIn(part: string): string[] | null {
  const s = part.trim()
  if (DATE_RE.test(s)) return [s]
  const m = RANGE_RE.exec(s)
  return m ? [m[1], m[2]] : null
}

/** An item id: one token with no space, digits in it, 8 characters or more
 *  ("20231219_071604_ssc12_u0002", a UUID, "DS1025-1006DA020"). */
export const isIdLike = (part: string): boolean => {
  const s = part.trim()
  return s.length >= 8 && /^[\w.:+-]+$/.test(s) && /\d/.test(s) && !DATE_RE.test(s)
}

export interface SourceLabelParts {
  /** The catalog's or source's title (the name's first part). */
  title: string
  /** The parts between the title and the date: an item's id or name. */
  items: string[]
  /** Every date the name writes, in order. */
  dates: string[]
}

/** A " · "-separated name split into its title, item parts and dates;
 *  `fallbackDate` (the view's date, ISO) when the name writes none. */
export function sourceLabelParts(name: string, fallbackDate?: string | null): SourceLabelParts {
  const parts = name.split(" · ").map((p) => p.trim()).filter(Boolean)
  const title = parts.shift() ?? ""
  const items: string[] = []
  const dates: string[] = []
  for (const p of parts) {
    const d = datesIn(p)
    if (d) dates.push(...d)
    else items.push(p)
  }
  if (!dates.length && fallbackDate) dates.push(fallbackDate)
  return { title, items, dates }
}

/** The dates as one: written once when they agree ("2023-12-19 ·
 *  2023-12-19" is one day; a year and a day in it, the day), else
 *  "first – last". Null with no date. */
export function dateSpan(dates: readonly string[]): string | null {
  const uniq = [...new Set(dates.map((d) => d.trim()).filter(Boolean))].sort()
  // A less precise date that a more precise one starts with says nothing more.
  const kept = uniq.filter((d) => !uniq.some((o) => o !== d && o.startsWith(d)))
  if (!kept.length) return null
  return kept.length === 1 ? kept[0] : `${kept[0]} – ${kept[kept.length - 1]}`
}

export interface ViewSourceLabel {
  /** The short label: title, needed item parts, date. */
  label: string
  /** Everything: title, every item part, date (the hover tooltip). */
  full: string
}

const join = (bits: (string | null | undefined)[]): string => bits.filter(Boolean).join(" · ")

/** The labels of the views shown, together: an item id is kept on a view
 *  only when another view has the same title and date but another item,
 *  or when the view has no date. Views given null get no label. */
export function viewSourceLabels<K extends string>(byView: Partial<Record<K, SourceLabelParts | null | undefined>>): Partial<Record<K, ViewSourceLabel>> {
  const entries = (Object.entries(byView) as [K, SourceLabelParts | null | undefined][]).filter((e): e is [K, SourceLabelParts] => !!e[1])
  const spans = new Map(entries.map(([k, p]) => [k, dateSpan(p.dates)]))
  const out: Partial<Record<K, ViewSourceLabel>> = {}
  for (const [k, p] of entries) {
    const span = spans.get(k) ?? null
    const ambiguous = !span || entries.some(([o, q]) => o !== k && q.title === p.title && spans.get(o) === span && q.items.join("\u0000") !== p.items.join("\u0000"))
    const items = ambiguous ? p.items : p.items.filter((i) => !isIdLike(i))
    out[k] = { label: join([p.title, ...items, span]), full: join([p.title, ...p.items, span]) }
  }
  return out
}

/** One view's label alone (no other view to tell it from). */
export const viewSourceLabel = (parts: SourceLabelParts): ViewSourceLabel => viewSourceLabels({ v: parts }).v!
