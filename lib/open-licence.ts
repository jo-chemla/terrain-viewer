// The Library's "Open licence only" switch: which entries are free to use,
// change and share, for any purpose, with at most a credit or the same
// licence on what is made from them (the Open Definition). Read from the
// licence the entry names, with the same reader as the Attribution page.
//   node scripts/test-lib.mjs lib/open-licence.test.ts
import { licenceFlags } from "./attribution-list"

interface LicensedEntry { id: string; licenseName?: string; diffMinuendId?: string; diffSubtrahendId?: string }

/** Not open either: terms that leave it to each survey, and a provider's API terms. */
const CASE_BY_CASE = /^Each survey's own licence \(see|^Per inventory|\bAPI terms\b/i

export function isOpenLicence(licence: string | undefined): boolean {
  return !!licence && !CASE_BY_CASE.test(licence) && licenceFlags(licence).every((f) => f === "share-alike")
}

/** A difference of two sources (dem-diff) names no licence of its own: it is
 *  open when both of its sources are. */
export function isOpenEntry(entry: LicensedEntry, byId: (id: string) => LicensedEntry | undefined): boolean {
  if (entry.licenseName) return isOpenLicence(entry.licenseName)
  const operands = [entry.diffMinuendId, entry.diffSubtrahendId].filter((id): id is string => !!id)
  return operands.length === 2 && operands.every((id) => isOpenLicence(byId(id)?.licenseName))
}
