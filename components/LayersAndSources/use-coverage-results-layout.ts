import { useAtom } from "jotai"
import { coverageResultsDefaults, type CoverageResultsKind, type CoverageSort } from "@/lib/coverage-results"
import { coverageResultsLargeAtom, coverageResultsSessionAtom, coverageResultsSortAtom, coverageResultsViewAtom } from "@/lib/settings-atoms"

/**
 * The coverage modal's size, layout and order for a list of this kind: what
 * the user picked this session, else the kind's defaults (old maps: large,
 * grid, oldest first; terrain: finest first), else the stored choice. The
 * grid is for pictures: when most hits have none (`pictured` false), rows.
 * A pick is kept for the session and stored as the default for the other lists.
 */
export function useCoverageResultsLayout(kind: CoverageResultsKind, pictured = true) {
  const [session, setSession] = useAtom(coverageResultsSessionAtom)
  const [view, setView] = useAtom(coverageResultsViewAtom)
  const [sort, setSort] = useAtom(coverageResultsSortAtom)
  const [large, setLarge] = useAtom(coverageResultsLargeAtom)
  const resolved = coverageResultsDefaults(kind, session, { view, sort, large }, pictured)
  return {
    ...resolved,
    setView: (v: "grid" | "list") => { setSession((s) => ({ ...s, view: v })); setView(v) },
    setSort: (v: CoverageSort) => { setSession((s) => ({ ...s, sort: v })); setSort(v) },
    setLarge: (v: boolean) => { setSession((s) => ({ ...s, large: v })); setLarge(v) },
  }
}
