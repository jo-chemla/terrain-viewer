import { useAtom } from "jotai"
import { coverageResultsDefaults, type CoverageResultsKind, type CoverageSort } from "@/lib/coverage-results"
import { coverageResultsSessionAtom, coverageResultsSortAtom } from "@/lib/settings-atoms"

/**
 * The coverage modal's size, layout and order for a list: what the user
 * picked this session, else large and as a grid when most hits have a
 * picture (`pictured`), compact and as rows otherwise; the order by the
 * list's kind (old maps oldest first, terrain finest first), else the stored
 * order. A size or layout pick lasts the session (until the page reloads)
 * for lists of the same majority (pictured or not), so the other kind still
 * opens its own way; the order is stored too.
 */
export function useCoverageResultsLayout(kind: CoverageResultsKind, pictured = true) {
  const [session, setSession] = useAtom(coverageResultsSessionAtom)
  const [sort, setSort] = useAtom(coverageResultsSortAtom)
  const resolved = coverageResultsDefaults(kind, session, { sort }, pictured)
  const slot = pictured ? "pictured" : "plain"
  return {
    ...resolved,
    setView: (v: "grid" | "list") => { setSession((s) => ({ ...s, [slot]: { ...s[slot], view: v } })) },
    setSort: (v: CoverageSort) => { setSession((s) => ({ ...s, sort: v })); setSort(v) },
    setLarge: (v: boolean) => { setSession((s) => ({ ...s, [slot]: { ...s[slot], large: v } })) },
  }
}
