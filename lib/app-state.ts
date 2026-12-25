// The app's state as the control panel sections see it: every URL field
// (QUERY_STATE_PARSERS in TerrainViewer.tsx, parsed by nuqs) plus the
// local beta flags TerrainViewer merges in. Type-only import, so no cycle at
// runtime.
import type { inferParserType } from "nuqs"
import type { QUERY_STATE_PARSERS } from "@/components/TerrainViewer"

export type AppState = inferParserType<typeof QUERY_STATE_PARSERS> & { tellsBeta: boolean; georefBeta: boolean; posterBeta: boolean }
/** TerrainViewer's setState, as the sections call it (a partial patch). */
export type SetAppState = (updates: Partial<AppState>) => void

/** A field read by a name built at runtime (a per-view suffix, a light index). */
export function stateField<T = unknown>(state: AppState, key: string): T | undefined {
  return (state as unknown as Record<string, T | undefined>)[key]
}

/** TerrainViewer's setState in full: a patch or a function of the current
 *  state, and nuqs's options (`shallow: false` makes a frame shareable). */
export type AppStateUpdater = (updates: Partial<AppState> | ((prev: AppState) => Partial<AppState>), options?: { shallow?: boolean }) => void
