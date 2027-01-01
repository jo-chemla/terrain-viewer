// EveryLandmark's catalog file, and which of its entries may be used. Pure functions, tested by
// lib/landmark-catalog.test.ts; scripts/build-landmarks-everylandmark.mjs reads the file with them.
//
// The catalog is one JSON list (their docs/development.md, "Read the catalog"): each entry has an
// `id`, a `revision`, `keys`, a `license`, its `rights` (access, expires, credit), the hashes of
// its `near` and `far` files, and, when it may be downloaded, a release ZIP under `download`.
// A "preview" entry is shown on their site only: it has no `download` and is never used.

export const CATALOG_URL = "https://everylandmark.7mlstudio.com/catalog.json"

/** Today as the catalog writes its dates (UTC). */
export const todayOf = (date = new Date()) => date.toISOString().slice(0, 10)

/** The maintainer's own filter, as he wrote it (issue 57 of the repository, 2027-01-01): a
 *  downloadable entry, whose rights review has not lapsed, with a file to download. */
export const isCleared = (m, today) => !!(m.rights?.access === "download" && m.rights.expires > today && m.download)

/** Why an entry is not used, for the build's report. */
export const whyNot = (m, today) =>
  m.rights?.access !== "download" ? `${m.rights?.access ?? "no rights record"} only: shown on their site, not to download`
  : !(m.rights.expires > today) ? `rights review expired on ${m.rights.expires}`
  : !m.download ? "no download in the catalog"
  : null

/** The catalog split in the entries to use and the others, each with its reason. */
export function cleared(catalog, today = todayOf()) {
  const kept = [], skipped = []
  for (const m of catalog) (isCleared(m, today) ? kept : skipped).push(isCleared(m, today) ? m : { id: m.id, why: whyNot(m, today) })
  return { kept, skipped }
}

/** The release tag an entry's ZIP belongs to (".../releases/download/<tag>/model-<id>.zip"), or null. */
export const releaseOf = (m, catalogUrl = CATALOG_URL) => {
  try { return /\/releases\/download\/([^/]+)\//.exec(new URL(m.download, catalogUrl).pathname)?.[1] ?? null } catch { return null }
}

/** Whole days from `today` to `date` (both yyyy-mm-dd), negative once past. */
export const daysUntil = (date, today = todayOf()) => Math.round((Date.parse(date) - Date.parse(today)) / 86400000)

/** The entries whose review lapses within `days`: the build warns about them, since the app stops
 *  drawing a model on that date and only a rebuild after their renewal brings it back. */
export const expiringWithin = (entries, days, today = todayOf()) =>
  entries.filter((m) => daysUntil(m.rights.expires, today) <= days).map((m) => ({ id: m.id, expires: m.rights.expires, days: daysUntil(m.rights.expires, today) }))
