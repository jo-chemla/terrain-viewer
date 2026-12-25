import type { AppState, SetAppState } from "@/lib/app-state"
import type React from "react"
import { bookmarksAtom } from "@/lib/bookmarks"
import { useState, useCallback, useEffect, useMemo, useRef } from "react"
import { createPortal } from "react-dom"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { Moon, Sun, Settings, ExternalLink, Trash2, ChevronDown, ChevronsDownUp, ChevronsUpDown, Sparkles, Compass, BookOpen, RotateCcw } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import { CollapsibleSection } from "./collapsible-section"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger, DialogClose } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  mapboxKeyAtom, maptilerKeyAtom, hereKeyAtom, planetKeyAtom, protomapsKeyAtom, planetAccessTokenAtom, cesiumIonKeyAtom, sentinelHubInstanceIdAtom, cesiumDetailOffsetAtom, titilerEndpointAtom, tileServerUrlAtom, glihtBaseUrlAtom,
  useCogProtocolVsTitilerAtom, transparentUiAtom, highResTerrainAtom,
  useClientExportAtom, customTerrainSourcesAtom, customBasemapSourcesAtom, cacheVizTilesAtom, nativeTerrainDrapeAtom, geHiDpiTilesAtom,
  customThemesAtom, atprotoBetaEnabledAtom,
  isSettingsAppearanceOpenAtom, isSettingsKeyboardShortcutsOpenAtom, isSettingsVisualizationModesOpenAtom,
  isSettingsStreamingOpenAtom, isSettingsStoragePersistenceOpenAtom, isSettingsBetaOpenAtom,
  isSettingsApiKeysOpenAtom, isSettingsMapBoundsOpenAtom, isSettingsCameraOpenAtom,
  isSettingsSaveProjectOpenAtom, isSettingsResourcesOpenAtom,
  isSettingsWhatsNewOpenAtom, lastSeenChangelogAtAtom, changelogViewAtom, changelogEntriesOpenAtom,
  isTourOpenAtom, isSettingsTileServiceOpenAtom, tileUrlsBetaEnabledAtom, reliefComputeAtom,
  mapBoundsAtom, MAP_BOUNDS_DEFAULTS, type MapBoundsSettings,
  verticalFovAtom, DEFAULT_VERTICAL_FOV, VERTICAL_FOV_MIN, VERTICAL_FOV_MAX, clampVerticalFov,
  maxPitchAtom, DEFAULT_MAX_PITCH, MAX_PITCH_MIN, MAX_PITCH_MAX, clampMaxPitch, cameraUnderTerrainAtom, narrowLensTilesAtom,
} from "@/lib/settings-atoms"
import { docsPageHref, CHANGELOG_ENTRIES, LATEST_CHANGELOG_RELEASED_AT, type ChangelogEntry } from "@/lib/changelog"
import { MAX_BOUNDS_MODES, type MaxBoundsMode } from "@/lib/max-bounds"
import { persistLocalCogsAtom } from "@/lib/local-file-store"
import { isOpfsSupported, estimateStorage, listPersistedCogs, clearAllPersistedCogs, formatBytes } from "@/lib/opfs-file-store"
import { listPersistedVectorLayers, clearAllPersistedVectorLayers } from "@/lib/opfs-vector-store"
import { persistVectorLayersAtom } from "./TerraDrawSystem"
import { useTheme } from "@/lib/controls-utils"
import { PasswordInput, SegmentedToggle } from "./controls-components"
import { MeteoFranceKeyField } from "./meteofrance-key-field"
import { meteoFranceKeyAtom } from "@/lib/settings-atoms"
import { TooltipIconButton } from "./controls-components"
import { JsonEditor } from "@/components/ui/json-editor"
import { ColorThemeSelect, SOURCE_GROUPS, DEFAULT_GROUP_SOURCES } from "@/components/theme-switcher"
import { useTheme as useColorTheme } from "@/components/theme-provider"
import { ThemeEditorPanel } from "theme-editor"
import { sortedThemes } from "@/lib/themes-config"
import { stripFrontmatter } from "@/lib/shared-docs"
import keyboardShortcutsRaw from "@/docs/content/docs/features/keyboard-shortcuts.mdx?raw"
import resourcesMaplibreRaw from "@/docs/content/docs/resources/maplibre.mdx?raw"
import creditsRaw from "@/docs/content/docs/resources/credits.mdx?raw"
import { fallbackToOnline } from "@/lib/online-asset-fallback"
import { GLIHT_DEFAULT_BASE } from "@/lib/gliht-kmz"
import { isDesktopApp } from "@/lib/desktop-bridge"
import { DesktopTileServiceSettings } from "./desktop-tile-service-section"
import { TileServiceSettings } from "./tile-service-section"
import vizModesDescriptionRaw from "@/docs/content/docs/features/visualization-modes-description.mdx?raw"
import { Tip } from "@/components/ui/tooltip"

// Single source of truth for these 4 sections lives in docs/content/docs/
// (rendered as real Fumadocs pages there too) — see lib/shared-docs.ts.
const KEYBOARD_SHORTCUTS_MARKDOWN = stripFrontmatter(keyboardShortcutsRaw)
const RESOURCES_MAPLIBRE_MARKDOWN = stripFrontmatter(resourcesMaplibreRaw)
export const CREDITS_MARKDOWN = stripFrontmatter(creditsRaw)
const VISUALIZATION_MODES_DESCRIPTION_MARKDOWN = stripFrontmatter(vizModesDescriptionRaw)

// Renders each shortcut as a plain stacked row (no bullet marker) with every
// backtick-code key styled as a keycap — matches the look every key already
// had before this content moved into shared markdown.
const KEYBOARD_SHORTCUTS_MARKDOWN_COMPONENTS: Components = {
  ul: ({ children }) => <div className="space-y-1.5 text-xs text-muted-foreground">{children}</div>,
  li: ({ children }) => <div>{children}</div>,
  code: ({ children }) => <kbd className="px-1.5 py-0.5 rounded border bg-muted font-mono text-foreground">{children}</kbd>,
  // The shared file groups shortcuts under ### headings and carries the odd
  // connecting sentence — render both at modal scale rather than the
  // browser-default heading/paragraph sizes.
  h3: ({ children }) => <p className="pt-2 text-xs font-semibold text-foreground">{children}</p>,
  p: ({ children }) => <p className="text-xs text-muted-foreground">{children}</p>,
  // Docs-root-relative links (e.g. /features/tools) point at the co-deployed
  // docs site — prefix with "docs" and keep it relative so it resolves under
  // whatever domain/subpath the app is served from (same reasoning as the
  // BookOpen "Open Documentation" button below).
  a: ({ href, children }) => (
    <a
      href={typeof href === "string" && href.startsWith("/") ? `docs${href}` : href}
      target="_blank"
      rel="noopener noreferrer"
      className="underline underline-offset-2 hover:text-foreground"
    >
      {children}
    </a>
  ),
}

// Renders each link as a full-width row with a trailing external-link icon —
// the same shape every resource link already had as hand-written JSX. Only
// fits documents that are a flat one-link-per-bullet list (Resources), not
// credits.mdx's multi-link bullets (Codetard, Mike Jenkin) — those need
// CREDITS_MARKDOWN_COMPONENTS's plain inline-link treatment instead.
const RESOURCE_LINKS_MARKDOWN_COMPONENTS: Components = {
  ul: ({ children }) => <div className="space-y-2 text-sm">{children}</div>,
  li: ({ children }) => <>{children}</>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between p-2 rounded hover:bg-muted cursor-pointer">
      <span>{children}</span><ExternalLink className="h-4 w-4 ml-auto shrink-0" />
    </a>
  ),
}

// footer-section.tsx's "Made by / Also see / Inspired by" credits — plain
// underlined inline links (a bullet can hold several) instead of the
// one-icon-per-row treatment above.
export const CREDITS_MARKDOWN_COMPONENTS: Components = {
  h3: ({ children }) => <p className="pt-1">{children}:</p>,
  ul: ({ children }) => <ul className="list-disc pl-6 space-y-0.5">{children}</ul>,
  a: ({ href, children }) => /^https:\/\/github\.com\/iconem\/terrain-viewer\/?$/i.test(href ?? "")
    // The app's own repo ("see repo"): underlined, with the GitHub mark after it.
    ? <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline cursor-pointer">{children}<GitHubMark className="h-3 w-3 shrink-0" /></a>
    : <a href={href} target="_blank" rel="noopener noreferrer" className="hover:underline cursor-pointer">{children}</a>,
}

// GitHub's mark (lucide dropped its brand icons), drawn in the text color.
const GitHubMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
  </svg>
)

// Visualization Modes section body — matches the original hand-written JSX's
// look (uppercase-tracking-wide mini group headers, bold term + muted
// definition rows) closely enough that this markdown source is a drop-in
// replacement, not just a same-wording approximation.
const VIZ_MODES_DESCRIPTION_MARKDOWN_COMPONENTS: Components = {
  h3: ({ children }) => <div className="pt-2 text-xs font-semibold text-foreground">{children}</div>,
  h4: ({ children }) => <div className="pt-2 text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">{children}</div>,
  p: ({ children }) => <p className="text-xs text-muted-foreground">{children}</p>,
  ul: ({ children }) => <ul className="list-disc pl-5 space-y-1.5 text-xs text-muted-foreground">{children}</ul>,
  em: ({ children }) => <em className="italic">{children}</em>,
  code: ({ children }) => <code className="bg-muted px-1 rounded text-xs">{children}</code>,
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
}

// Built once at module scope (sortedThemes never changes at runtime) — the
// Basic section's "Load Preset" picker in the advanced theme editor, grouped
// the same way as ColorThemeSelect's own dropdown for a consistent picture of
// where each preset came from. sortedThemes[0] is always the app's own
// baseline "Default" theme — pulled into its own leading group instead of
// being lumped inside "tweakcn.com" (see theme-switcher.tsx's ColorThemeSelect
// for the same treatment).
const PRESET_GROUPS = [
  {
    label: "Default",
    options: [sortedThemes[0], ...sortedThemes.slice(1).filter((t) => t.source && DEFAULT_GROUP_SOURCES.has(t.source))]
      .map((t) => ({ value: t.name, label: t.title })),
  },
  ...SOURCE_GROUPS
    .map((group) => ({
      label: group.label,
      options: sortedThemes.slice(1).filter((t) => (t.source ?? "tweakcn") === group.key).map((t) => ({ value: t.name, label: t.title })),
    }))
    .filter((group) => group.options.length > 0),
]

// Every top-level settings section folds independently (CollapsibleSection,
// ./collapsible-section.tsx), persisted via its own atomWithStorage field.

// Shared markdown-element styling for changelog TL;DR bullets — this dialog has
// no markdown renderer anywhere else, so these mirror the same text-xs/text-sm/
// text-muted-foreground conventions already used throughout it rather than
// pulling in a typography plugin for one section. Only inline-level elements:
// a TL;DR block is always just a bullet list (see lib/changelog.ts), never
// headings/paragraphs.
// `onImageClick` is threaded in from SettingsDialog rather than reading/
// writing a module-level ref — a screenshot/gif is embedded at whatever width
// fits the TL;DR bullet list (see the `img` renderer below), far too small to
// actually read, so clicking one opens it full-size in the lightbox dialog
// instead (see SettingsDialog's lightboxImage state).
// A TL;DR may end with a table. One with a label column and two numeric
// columns ("Before", "Now", then an optional "Gain") is a before/after
// comparison and is drawn as bars: the times range from 10 ms to 10 s, so one
// shared axis would flatten most rows; each row is indexed to its own Before
// instead (the track is Before, the fill is Now), with the real figures and
// the gain as text beside it. A cell may carry a second setting in
// parentheses, "Sky View Factor, radius 8 (32) | 3772 (10399) | 590 (1190)",
// which becomes a second bar row. Any other table is drawn as a plain table.
// CHANGELOG.md keeps an ordinary markdown table, which is what GitHub and the
// docs changelog page show.
/** What this file reads of a hast node (react-markdown's `node` prop). */
interface HastNode { type?: string; value?: string; tagName?: string; children?: HastNode[] }
const hastText = (n: HastNode | undefined): string => (n?.type === "text" ? n.value ?? "" : (n?.children ?? []).map(hastText).join(""))
const hastRows = (table: HastNode | undefined): string[][] => {
  const rows: string[][] = []
  const walk = (n: HastNode | undefined) => {
    if (n?.tagName === "tr") rows.push((n.children ?? []).filter((c) => c.tagName === "th" || c.tagName === "td").map((c) => hastText(c).trim()))
    else (n?.children ?? []).forEach(walk)
  }
  walk(table)
  return rows
}
/** "a (b)" as ["a", "b"], "a" as ["a"]. */
const splitParen = (cell: string): string[] => {
  const m = cell.match(/^(.*?)\s*\(([^)]*)\)\s*$/)
  return m ? [m[1].trim(), m[2].trim()] : [cell.trim()]
}
/** One bar row per setting: "X, radius 8 (32)" with "3772 (10399)" and
 *  "590 (1190)" gives "X, radius 8" and "X, radius 32" (the parenthesised
 *  words replace as many trailing words of the label). */
const comparisonRows = (body: string[][]): { label: string; before: number; now: number }[] | null => {
  const out: { label: string; before: number; now: number }[] = []
  for (const r of body) {
    const labels = splitParen(r[0] ?? ""), befores = splitParen(r[1] ?? ""), nows = splitParen(r[2] ?? "")
    if (befores.length !== nows.length) return null
    for (let i = 0; i < befores.length; i++) {
      const before = Number(befores[i]), now = Number(nows[i])
      if (!(before > 0) || !(now >= 0)) return null
      let label = labels[0]
      if (i > 0 && labels[1]) {
        const words = labels[0].split(" "), alt = labels[1].split(" ")
        label = [...words.slice(0, Math.max(0, words.length - alt.length)), ...alt].join(" ")
      }
      out.push({ label, before, now })
    }
  }
  return out
}
const formatGain = (ratio: number) => (ratio >= 10 ? String(Math.round(ratio)) : ratio.toFixed(1)) + "x"
const ChangelogTable: React.FC<{ node?: HastNode }> = ({ node }) => {
  const [head, ...body] = hastRows(node)
  if (!head) return null
  const rows = (head.length === 3 || head.length === 4) && body.length > 0 ? comparisonRows(body) : null
  if (!rows) {
    return (
      <div className="overflow-x-auto">
        <table className="text-xs text-muted-foreground">
          <thead><tr>{head.map((h, i) => <th key={i} className="pr-3 text-left font-semibold text-foreground">{h}</th>)}</tr></thead>
          <tbody>{body.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="pr-3 py-0.5">{c}</td>)}</tr>)}</tbody>
        </table>
      </div>
    )
  }
  const unit = head[1].match(/\(([^)]+)\)/)?.[1] ?? ""
  const name = (h: string) => h.replace(/\s*\([^)]*\)\s*$/, "")
  return (
    <div className="space-y-1 pt-1 text-xs text-muted-foreground" role="table" aria-label={`${head[0]}: ${name(head[1])} and ${name(head[2])}`}>
      <div className="flex items-center gap-3">
        <span className="flex-1 min-w-0 truncate font-semibold text-foreground">{head[0]}{unit ? `, ${unit}` : ""}</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm bg-muted-foreground/25" />{name(head[1])}</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm bg-primary" />{name(head[2])}</span>
      </div>
      {rows.map(({ label, before, now }, i) => {
        const gain = formatGain(before / Math.max(now, 1e-9))
        return (
          <Tip key={i} content={`${label}: ${before} ${unit} before, ${now} ${unit} now (${gain} faster)`}><div role="row" className="grid grid-cols-[minmax(0,10.5rem)_minmax(1.5rem,1fr)_auto_2.5rem] items-center gap-2">
            <span role="cell" className="truncate">{label}</span>
            <span role="presentation" className="h-2 rounded-sm bg-muted-foreground/25 overflow-hidden">
              <span className="block h-full rounded-sm bg-primary" style={{ width: `${Math.max(2, Math.min(100, (now / before) * 100))}%` }} />
            </span>
            <span role="cell" className="tabular-nums whitespace-nowrap text-right min-w-[5.5rem]">
              {before} <span aria-hidden>/</span> <span className="font-semibold text-foreground">{now}</span>
            </span>
            <span role="cell" className="tabular-nums whitespace-nowrap text-right font-semibold text-foreground">{gain}</span>
          </div></Tip>
        )
      })}
    </div>
  )
}


function changelogMarkdownComponents(onImageClick: (src: string, alt?: string) => void): Components {
  return {
    table: ChangelogTable,
    ul: ({ children }) => <ul className="list-disc pl-4 space-y-1.5 text-sm text-muted-foreground">{children}</ul>,
    strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
    code: ({ children }) => <code className="bg-muted px-1 rounded text-xs">{children}</code>,
    a: ({ href, children }) => <a href={docsPageHref(href)} target="_blank" rel="noopener noreferrer" className="underline">{children}</a>,
    img: ({ src, alt }) => (
      <img
        src={src}
        alt={alt}
        className="rounded border max-w-full my-2 cursor-zoom-in hover:opacity-90 transition-opacity"
        onError={fallbackToOnline}
        onClick={() => { if (src) onImageClick(src, alt) }}
      />
    ),
  }
}

// Renders a list of changelog entries as heading + TL;DR-only markdown — used
// for both the "since you last looked" highlights and the "full changelog"
// view (settings-dialog.tsx never renders the dev-oriented Features/Bug Fixes
// prose from CHANGELOG.md).
const ChangelogEntryList: React.FC<{ entries: ChangelogEntry[]; onImageClick: (src: string, alt?: string) => void }> = ({ entries, onImageClick }) => {
  const markdownComponents = useMemo(() => changelogMarkdownComponents(onImageClick), [onImageClick])
  const [entriesOpen, setEntriesOpen] = useAtom(changelogEntriesOpenAtom)
  return (
    <div className="space-y-3">
      {entries.map((entry) => {
        const key = entry.releasedAt
        const isOpen = entriesOpen[key] ?? true // missing key = expanded by default
        return (
          <div key={key} className="space-y-1.5">
            <div
              className="flex items-center gap-2 flex-wrap cursor-pointer"
              onClick={() => setEntriesOpen((prev) => ({ ...prev, [key]: !isOpen }))}
            >
              <Badge variant="secondary" className="rounded-full">{entry.releasedDate}</Badge>
              <span className="text-xs font-semibold text-foreground flex-1 min-w-0">{entry.heading}</span>
              <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${isOpen ? "" : "-rotate-90"}`} />
            </div>
            {isOpen && (
              entry.tldrMarkdown ? (
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                  {entry.tldrMarkdown}
                </ReactMarkdown>
              ) : (
                <p className="text-xs text-muted-foreground italic">No summary for this release yet.</p>
              )
            )}
          </div>
        )
      })}
    </div>
  )
}

// The project-config export leaves these state keys out (see handleCopyProject).
const EXCLUDED_STATE_KEYS = ["project", "terrainUrl", "basemapUrl"]

export const SettingsDialog: React.FC<{ isOpen: boolean; onOpenChange: (open: boolean) => void; state: AppState, setState: SetAppState; historicalMode?: boolean }> = ({ isOpen, onOpenChange, state, setState, historicalMode = false }) => {
  // Settings → Map bounds: local (lib/settings-atoms.ts mapBoundsAtom), not in the URL.
  const [mapBoundsStored, setMapBoundsStored] = useAtom(mapBoundsAtom)
  const mapBounds = { ...MAP_BOUNDS_DEFAULTS, ...mapBoundsStored }
  const setMapBounds = (patch: Partial<MapBoundsSettings>) => setMapBoundsStored((prev) => ({ ...MAP_BOUNDS_DEFAULTS, ...prev, ...patch }))
  const { theme, toggleTheme, setTheme: setAppTheme } = useTheme()
  const { setTheme: setColorTheme } = useColorTheme()
  const [showThemeEditor, setShowThemeEditor] = useState(false)
  const setCustomThemes = useSetAtom(customThemesAtom)
  const setIsTourOpen = useSetAtom(isTourOpenAtom)

  // Fold-all/expand-all for the settings dialog's own sections — same idea as
  // the sidebar's chevron button (TerrainControlPanel.tsx). Each of these is a
  // PrimitiveAtom<boolean>-shaped view onto one field of the single coalesced
  // "settingsSectionsOpen" atom (see lib/settings-atoms.ts's booleanField).
  const [isWhatsNewOpen, setIsWhatsNewOpen] = useAtom(isSettingsWhatsNewOpenAtom)
  const [atprotoBeta, setAtprotoBeta] = useAtom(atprotoBetaEnabledAtom)
  const [isAppearanceOpen, setIsAppearanceOpen] = useAtom(isSettingsAppearanceOpenAtom)
  const [isKeyboardShortcutsOpen, setIsKeyboardShortcutsOpen] = useAtom(isSettingsKeyboardShortcutsOpenAtom)
  const [isVisualizationModesOpen, setIsVisualizationModesOpen] = useAtom(isSettingsVisualizationModesOpenAtom)
  const [isStreamingOpen, setIsStreamingOpen] = useAtom(isSettingsStreamingOpenAtom)
  const [isStoragePersistenceOpen, setIsStoragePersistenceOpen] = useAtom(isSettingsStoragePersistenceOpenAtom)
  const [isBetaOpen, setIsBetaOpen] = useAtom(isSettingsBetaOpenAtom)
  const [isApiKeysOpen, setIsApiKeysOpen] = useAtom(isSettingsApiKeysOpenAtom)
  const [isMapBoundsOpen, setIsMapBoundsOpen] = useAtom(isSettingsMapBoundsOpenAtom)
  const [isCameraOpen, setIsCameraOpen] = useAtom(isSettingsCameraOpenAtom)
  const [verticalFov, setVerticalFov] = useAtom(verticalFovAtom)
  const [maxPitch, setMaxPitch] = useAtom(maxPitchAtom)
  const [cameraUnderTerrain, setCameraUnderTerrain] = useAtom(cameraUnderTerrainAtom)
  const [narrowLensTiles, setNarrowLensTiles] = useAtom(narrowLensTilesAtom)
  const [isSaveProjectOpen, setIsSaveProjectOpen] = useAtom(isSettingsSaveProjectOpenAtom)
  const [isResourcesOpen, setIsResourcesOpen] = useAtom(isSettingsResourcesOpenAtom)
  const [isTileServiceOpen, setIsTileServiceOpen] = useAtom(isSettingsTileServiceOpenAtom)
  const [tileUrlsBeta, setTileUrlsBeta] = useAtom(tileUrlsBetaEnabledAtom)
  const [reliefCompute, setReliefCompute] = useAtom(reliefComputeAtom)
  const settingsSectionOpenStates = [
    isWhatsNewOpen, isAppearanceOpen, isKeyboardShortcutsOpen, isVisualizationModesOpen, isStreamingOpen,
    isStoragePersistenceOpen, isBetaOpen, isTileServiceOpen,
    isApiKeysOpen, isMapBoundsOpen, isCameraOpen, isSaveProjectOpen, isResourcesOpen,
  ]
  const settingsSectionSetters = [
    setIsWhatsNewOpen, setIsAppearanceOpen, setIsKeyboardShortcutsOpen, setIsVisualizationModesOpen, setIsStreamingOpen,
    setIsStoragePersistenceOpen, setIsBetaOpen, setIsTileServiceOpen,
    setIsApiKeysOpen, setIsMapBoundsOpen, setIsCameraOpen, setIsSaveProjectOpen, setIsResourcesOpen,
  ]
  const allSettingsFolded = settingsSectionOpenStates.every((open) => !open)
  const handleFoldExpandAllSettings = () => {
    const next = allSettingsFolded
    settingsSectionSetters.forEach((setter) => setter(next))
  }
  // The theme-editor package has no built-in preset library (see README) — this
  // just hands its "Load Preset" picker off to the same setter ColorThemeSelect
  // uses. That flips this app's own data-theme attribute, which the editor's
  // MutationObserver (useThemeEditor.ts) already watches and re-snapshots from,
  // so no extra plumbing is needed on the editor's side.
  const handleLoadPreset = useCallback((name: string) => setColorTheme(name), [setColorTheme])
  // Auto-suffixes if the name collides with a BUILT-IN preset — otherwise two
  // [data-theme="cyberpunk-light"] rules (the real preset's + a same-named
  // custom save) would exist at once, and Radix Select would have two items
  // sharing one value. Saving over an EXISTING custom theme under the same
  // name is still a normal upsert (that's the "update" path), just never a
  // built-in one.
  const handleSaveTheme = useCallback((name: string, css: string) => {
    const isBuiltInCollision = sortedThemes.some((t) => t.name === name)
    const safeName = isBuiltInCollision ? `${name}-custom` : name
    const safeCss = isBuiltInCollision
      ? css.split(`"${name}-light"`).join(`"${safeName}-light"`).split(`"${name}-dark"`).join(`"${safeName}-dark"`)
      : css
    setCustomThemes((prev) => [...prev.filter((t) => t.name !== safeName), { name: safeName, css: safeCss }])
  }, [setCustomThemes])
  // The theme-editor package has no way to see this app's own light/dark
  // toggle, so Randomize's coin-flipped mode is synced back here. Sets the
  // ABSOLUTE target rather than comparing against `theme` and conditionally
  // toggling — rapid repeated calls (e.g. mashing the dice button) fire
  // faster than React re-renders, so a comparison against the `theme`
  // closure can read a stale value and desync from what was actually just
  // randomized; an idempotent direct set can't drift regardless of timing.
  const handleModeChange = useCallback((isDark: boolean) => {
    setAppTheme(isDark ? "dark" : "light")
  }, [setAppTheme])
  // const theme = state.theme
  // const setTheme = useCallback((v: string) => setState({theme: v}), [setState])
  // const toggleTheme = useCallback(() => setTheme(theme === "light" ? "dark" : "light"), [theme, setTheme])
  
  const [mapboxKey, setMapboxKey] = useAtom(mapboxKeyAtom)
  const [maptilerKey, setMaptilerKey] = useAtom(maptilerKeyAtom)
  const [hereKey, setHereKey] = useAtom(hereKeyAtom)
  const [planetKey, setPlanetKey] = useAtom(planetKeyAtom)
  const [protomapsKey, setProtomapsKey] = useAtom(protomapsKeyAtom)
  const [planetAccessToken, setPlanetAccessToken] = useAtom(planetAccessTokenAtom)
  const [cesiumIonKey, setCesiumIonKey] = useAtom(cesiumIonKeyAtom)
  const [shInstanceId, setShInstanceId] = useAtom(sentinelHubInstanceIdAtom)
  const [meteoFranceKey, setMeteoFranceKey] = useAtom(meteoFranceKeyAtom)
  const [cesiumDetailOffset, setCesiumDetailOffset] = useAtom(cesiumDetailOffsetAtom)
  const [titilerEndpoint, setTitilerEndpoint] = useAtom(titilerEndpointAtom)
  const tileServerUrl = useAtomValue(tileServerUrlAtom)
  const [glihtBaseUrl, setGlihtBaseUrl] = useAtom(glihtBaseUrlAtom)
  const glihtHelp = `Where the NASA G-LiHT KMZs are read from. Default: the tile service on this computer, ${GLIHT_DEFAULT_BASE}; when it does not answer, NASA's host is tried directly and a message says so. Empty (clear the field): NASA's host only, which sends no CORS header, so a CORS-unblocking browser extension is needed. Or another tile service (its address followed by /proxy/gliht${tileServerUrl ? `, e.g. ${tileServerUrl.replace(/\/+$/, "")}/proxy/gliht` : ""}), or any CORS proxy written with {url} where the address goes.`
  const [apiKeysViewMode, setApiKeysViewMode] = useState<"individual" | "batch">("individual")
  const [batchApiKeys, setBatchApiKeys] = useState("")
  const [useCogProtocolVsTitiler, setUseCogProtocolVsTitiler] = useAtom(useCogProtocolVsTitilerAtom)
  const [isTransparentUi, setTransparentUi] = useAtom(transparentUiAtom)
  const [highResTerrain, setHighResTerrain] = useAtom(highResTerrainAtom)
  const [useClientExport, setUseClientExport] = useAtom(useClientExportAtom)
  const [cacheVizTiles, setCacheVizTiles] = useAtom(cacheVizTilesAtom)
  const [nativeTerrainDrape, setNativeTerrainDrape] = useAtom(nativeTerrainDrapeAtom)
  const [geHiDpiTiles, setGeHiDpiTiles] = useAtom(geHiDpiTilesAtom)
  const [persistLocalCogs, setPersistLocalCogs] = useAtom(persistLocalCogsAtom)
  const [persistVectorLayers, setPersistVectorLayers] = useAtom(persistVectorLayersAtom)
  const opfsSupported = isOpfsSupported()
  const [opfsSummary, setOpfsSummary] = useState<{ count: number; bytes: number; quotaBytes: number | null } | null>(null)
  const [opfsVectorSummary, setOpfsVectorSummary] = useState<{ count: number; bytes: number; quotaBytes: number | null } | null>(null)
  const [customTerrainSources] = useAtom(customTerrainSourcesAtom)
  const [customBasemapSources] = useAtom(customBasemapSourcesAtom)
  const [projectId, setProjectId] = useState("")
  const [projectName, setProjectName] = useState("")
  const [projectCopied, setProjectCopied] = useState(false)

  // Which changelog screenshot/gif is currently blown up in the lightbox
  // dialog (see changelogMarkdownComponents' `img` renderer above) — null
  // means the lightbox is closed.
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt?: string } | null>(null)
  const handleChangelogImageClick = useCallback((src: string, alt?: string) => setLightboxImage({ src, alt }), [])
  // Deliberately NOT a nested Base UI <Dialog> (which is what this used to
  // be) — nesting one modal Dialog inside another already-open one broke
  // Base UI's own outside-press dismissal (DialogRoot's `outsidePress` only
  // accepts a click as "outside" while a dialog is the topmost one AND the
  // click lands exactly on ITS OWN tracked backdrop element; confirmed via
  // Escape, gated by that same isTopmost check, closing the lightbox fine
  // while a real backdrop click did not), and worse, once that WAS forced to
  // work via a manual click-outside handler here, the exact same click event
  // then fell through the closing lightbox to the Settings dialog's OWN
  // Base UI dismiss listener too (mousedown/click firing after pointerdown
  // has already unmounted the lightbox makes Settings look "topmost" again
  // mid-gesture), closing BOTH. A plain self-contained overlay with its own
  // Escape/outside-click handling sidesteps that whole cascade.
  const lightboxContentRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!lightboxImage) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      // Capture phase + stopPropagation — this custom overlay never tells
      // the Settings dialog's Base UI DialogRoot it has a nested dialog open
      // (there's no such registration for a plain portal), so Settings
      // always considers itself topmost and its OWN Escape handling (bubble
      // phase) would otherwise also fire on the same keydown and close it.
      e.stopPropagation()
      setLightboxImage(null)
    }
    document.addEventListener("keydown", handleKeyDown, true)
    return () => document.removeEventListener("keydown", handleKeyDown, true)
  }, [lightboxImage])
  const handleLightboxOverlayClick = useCallback((e: React.MouseEvent) => {
    if (lightboxContentRef.current && !lightboxContentRef.current.contains(e.target as Node)) {
      setLightboxImage(null)
    }
  }, [])

  const [lastSeenChangelogAt, setLastSeenChangelogAt] = useAtom(lastSeenChangelogAtAtom)
  const isWhatsNewSectionOpen = useAtomValue(isSettingsWhatsNewOpenAtom)
  // Frozen at first render, before either effect below can overwrite the atom —
  // so the "N new"/highlighted-entries list stays stable for this whole
  // component lifetime even once opening the dialog marks everything seen
  // for *next* time.
  const [unseenSinceSnapshot] = useState(lastSeenChangelogAt)
  const unseenChangelogEntries = useMemo(() => (
    // Plain ISO-string comparison — robust to CHANGELOG.md entries being
    // retitled (unlike comparing by heading text) and to reordering, since it
    // doesn't rely on array position at all.
    CHANGELOG_ENTRIES.filter((e) => e.releasedAt > unseenSinceSnapshot)
  ), [unseenSinceSnapshot])
  const hasUnseenChangelog = unseenChangelogEntries.length > 0
  const [changelogView, setChangelogView] = useAtom(changelogViewAtom)
  const [changelogEntriesOpen, setChangelogEntriesOpen] = useAtom(changelogEntriesOpenAtom)
  const visibleChangelogEntries = changelogView === "changes" ? unseenChangelogEntries : CHANGELOG_ENTRIES
  const allChangelogEntriesFolded = visibleChangelogEntries.length > 0 && visibleChangelogEntries.every((e) => changelogEntriesOpen[e.releasedAt] === false)
  const handleFoldExpandAllChangelog = useCallback(() => {
    const next = allChangelogEntriesFolded // currently all folded -> expand; otherwise -> fold
    setChangelogEntriesOpen((prev) => {
      const updated = { ...prev }
      visibleChangelogEntries.forEach((e) => { updated[e.releasedAt] = next })
      return updated
    })
  }, [allChangelogEntriesFolded, visibleChangelogEntries, setChangelogEntriesOpen])

  // Only once the What's New section is actually open (not merely because
  // Settings itself is open for something unrelated, like API keys) does it
  // clear the badge for next time, same as Discord/Slack.
  useEffect(() => {
    if (isOpen && isWhatsNewSectionOpen) setLastSeenChangelogAt(LATEST_CHANGELOG_RELEASED_AT)
  }, [isOpen, isWhatsNewSectionOpen, setLastSeenChangelogAt])

  // Excluded from initialState: `project` itself (avoid self-reference) and
  // terrainUrl/basemapUrl (the *other* embed mechanism — redundant/conflicting
  // with a project preset, which seeds full custom-source objects instead).
  // (EXCLUDED_STATE_KEYS, a module constant.)

  const handleCopyProjectJson = useCallback(() => {
    const initialState: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(state)) {
      if (!EXCLUDED_STATE_KEYS.includes(key)) initialState[key] = value
    }

    // Any referenced source that isn't a builtin needs to travel WITH the preset —
    // a fresh visitor's browser has never seen it, so pull it out of the current
    // customTerrainSources/customBasemapSources lists by id.
    // Every view slot (A-H), not just A/B — a 2x2/3x1/3x2/4x2 grid can
    // reference a custom source from any of them.
    const referencedTerrainIds = [state.sourceA, state.sourceB, state.sourceC, state.sourceD, state.sourceE, state.sourceF, state.sourceG, state.sourceH].filter(Boolean)
    const referencedBasemapIds = [
      state.basemapSource, state.basemapSourceA, state.basemapSourceB, state.basemapSourceC, state.basemapSourceD, state.basemapSourceE, state.basemapSourceF, state.basemapSourceG, state.basemapSourceH,
      ...(state.overlayBasemapIds || []),
    ].filter(Boolean)
    const usedTerrainSources = customTerrainSources.filter((s) => referencedTerrainIds.includes(s.id))
    const usedBasemapSources = customBasemapSources.filter((s) => referencedBasemapIds.includes(s.id))

    const config: Record<string, unknown> = {
      id: projectId || "my-project",
      name: projectName || "My Project",
      initialState,
    }
    if (usedTerrainSources.length) config.customTerrainSources = usedTerrainSources
    if (usedBasemapSources.length) config.customBasemapSources = usedBasemapSources

    const snippet = JSON.stringify({ [projectId || "my-project"]: config }, null, 2)
    navigator.clipboard.writeText(snippet)
    setProjectCopied(true)
    setTimeout(() => setProjectCopied(false), 2000)
  }, [state, projectId, projectName, customTerrainSources, customBasemapSources])

  const refreshOpfsSummary = useCallback(async () => {
    if (!opfsSupported) return
    const [entries, estimate] = await Promise.all([listPersistedCogs(), estimateStorage()])
    setOpfsSummary({
      count: entries.length,
      bytes: entries.reduce((sum, e) => sum + e.size, 0),
      quotaBytes: estimate.quotaBytes,
    })
  }, [opfsSupported])

  const refreshOpfsVectorSummary = useCallback(async () => {
    if (!opfsSupported) return
    const [entries, estimate] = await Promise.all([listPersistedVectorLayers(), estimateStorage()])
    setOpfsVectorSummary({
      count: entries.length,
      bytes: entries.reduce((sum, e) => sum + e.size, 0),
      quotaBytes: estimate.quotaBytes,
    })
  }, [opfsSupported])

  // Refresh whenever the dialog opens — cheap, and the persisted set can
  // change any time a local COG or drawn/imported vector layer is added/
  // deleted elsewhere in the sidebar.
  useEffect(() => {
    if (isOpen) {
      refreshOpfsSummary()
      refreshOpfsVectorSummary()
    }
  }, [isOpen, refreshOpfsSummary, refreshOpfsVectorSummary])

  const handleClearPersistedCogs = useCallback(async () => {
    await clearAllPersistedCogs()
    refreshOpfsSummary()
  }, [refreshOpfsSummary])

  const handleClearPersistedVectorLayers = useCallback(async () => {
    await clearAllPersistedVectorLayers()
    refreshOpfsVectorSummary()
  }, [refreshOpfsVectorSummary])

  // Bookmarks live in localStorage (bookmarksAtom, key "bookmarks"), always
  // kept: a count, the stored size and a Clear next to the two OPFS stores.
  const [bookmarks, setBookmarks] = useAtom(bookmarksAtom)
  const bookmarksBytes = useMemo(() => {
    try { return new Blob([localStorage.getItem("bookmarks") ?? ""]).size } catch { return 0 }
    // bookmarks is not read: it is the trigger to re-measure the stored entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookmarks])
  const bookmarkViews = useMemo(() => bookmarks.reduce((n, b) => n + ("views" in b && Array.isArray(b.views) ? b.views.length : 1), 0), [bookmarks])
  const handleClearBookmarks = useCallback(() => {
    if (window.confirm(`Delete all ${bookmarks.length} bookmarks from this browser? The featured presets stay.`)) setBookmarks([])
  }, [bookmarks.length, setBookmarks])

  // Names match each var's VITE_-prefixed .env counterpart exactly (see .env) —
  // so a key=value block can be copy-pasted either direction just by adding or
  // stripping "VITE_", rather than needing a mental mapping between the two.
  // A plain view-mode toggle (not a modal edit flow), so every switch commits
  // immediately in whichever direction it's headed — into batch mode snapshots
  // the current individual values into the textarea, out of it parses the
  // textarea back into them. There's deliberately no "Cancel": switching away
  // from Batch always commits whatever text is currently there.
  const handleApiKeysViewModeChange = useCallback((mode: "individual" | "batch") => {
    if (mode === "batch") {
      setBatchApiKeys([`MAPBOX_ACCESS_TOKEN=${mapboxKey}`, `MAPTILER_API_KEY=${maptilerKey}`, `HERE_API_KEY=${hereKey}`, `PLANET_API_KEY=${planetKey}`, `CESIUM_ION_TOKEN=${cesiumIonKey}`, `SENTINEL_HUB_INSTANCE_ID=${shInstanceId}`, `METEO_FRANCE_API_KEY=${meteoFranceKey}`].join("\n"))
    } else {
      batchApiKeys.split("\n").forEach((line) => {
        // Split on the FIRST "=" only: a base64 token can legitimately carry
        // "=" padding, and split("=") would silently truncate it.
        const eq = line.indexOf("=")
        const key = eq === -1 ? "" : line.slice(0, eq)
        const value = eq === -1 ? "" : line.slice(eq + 1)
        if (key && value) {
          if (key.trim() === "MAPBOX_ACCESS_TOKEN") setMapboxKey(value.trim())
          if (key.trim() === "MAPTILER_API_KEY") setMaptilerKey(value.trim())
          if (key.trim() === "HERE_API_KEY") setHereKey(value.trim())
          if (key.trim() === "PLANET_API_KEY") setPlanetKey(value.trim())
          if (key.trim() === "CESIUM_ION_TOKEN") setCesiumIonKey(value.trim())
          if (key.trim() === "SENTINEL_HUB_INSTANCE_ID") setShInstanceId(value.trim())
          if (key.trim() === "METEO_FRANCE_API_KEY") setMeteoFranceKey(value.trim())
        }
      })
    }
    setApiKeysViewMode(mode)
  }, [batchApiKeys, mapboxKey, maptilerKey, hereKey, planetKey, cesiumIonKey, shInstanceId, meteoFranceKey, setMapboxKey, setMaptilerKey, setHereKey, setPlanetKey, setCesiumIonKey, setShInstanceId, setMeteoFranceKey])

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open, eventDetails) => {
        // The advanced theme editor is portaled to <body> as a sibling of this
        // dialog (not inside its content), so a click inside it counts as
        // "outside" and Base UI would dismiss the Settings dialog. Keep the
        // dialog open when the interaction originates within the editor panel
        // (.tec-panel).
        if (!open && eventDetails.reason === "outside-press") {
          const target = (eventDetails.event as Event | undefined)?.target as HTMLElement | null
          if (target?.closest?.(".tec-panel")) {
            eventDetails.cancel()
            return
          }
        }
        onOpenChange(open)
      }}
    >
      <div className="relative inline-block">
        <DialogTrigger
          render={
            <TooltipIconButton
              id="tour-settings-button"
              icon={Settings}
              tooltip="Settings"
            />
          }
        />
        {hasUnseenChangelog && (
          <span className="absolute top-0.5 right-0.5 h-2 w-2 rounded-full bg-primary pointer-events-none" />
        )}
      </div>

      <DialogContent
        className="sm:max-w-2xl max-h-[80vh] overflow-y-auto"
        showCloseButton={false}
      >
        {/* Sticky band: the title and its buttons stay in view while the
            sections scroll (the dialog box is the scroll container). The
            negative margins span the box's p-6 so the band is opaque edge to
            edge; pt-6 replaces the padding it covers. */}
        <div className="sticky -top-6 z-20 -mx-6 -mt-6 px-6 pt-6 pb-3 bg-background border-b border-border/60">
        <div className="absolute top-4 right-4 flex items-center gap-1">
          <TooltipIconButton
            icon={Compass}
            tooltip="Take the tour"
            onClick={() => { onOpenChange(false); setIsTourOpen(true) }}
          />
          <TooltipIconButton
            icon={BookOpen}
            tooltip="Open Documentation"
            // Relative (not "/docs/") so this resolves correctly whichever
            // domain/subpath the app itself is currently served from — see
            // vite.config.ts's own `base: "./"` and docs/next.config.mjs's
            // matching `basePath: "/docs"` (the docs app's static export is
            // copied into dist/docs alongside the app by the GH Pages
            // workflow; in dev, vite.config.ts's own /docs proxy forwards
            // here to the docs app's separate dev server instead).
            href="docs/overview/"
          />
          <TooltipIconButton
            icon={allSettingsFolded ? ChevronsUpDown : ChevronsDownUp}
            tooltip={allSettingsFolded ? "Expand all sections" : "Fold all sections"}
            onClick={handleFoldExpandAllSettings}
          />
          <DialogClose className="cursor-pointer rounded-sm opacity-70 transition-opacity hover:opacity-100">✕</DialogClose>
        </div>
        <DialogHeader className="pr-36">
          <DialogTitle>Settings & Resources</DialogTitle>
          <DialogDescription>Configure API keys, application settings, and explore related resources</DialogDescription>
        </DialogHeader>
        </div>
        <div className="space-y-6">
          <CollapsibleSection
            title="What's New - Changelog"
            openAtom={isSettingsWhatsNewOpenAtom}
            contentClassName="space-y-3 pt-2"
            headerExtra={
              <div className="flex items-center gap-3">
                {hasUnseenChangelog && (
                  <span className="flex items-center gap-1 text-xs font-medium text-primary-foreground bg-primary rounded-full px-2 py-0.5">
                    <Sparkles className="h-3 w-3" /> {unseenChangelogEntries.length} new
                  </span>
                )}
                <TooltipIconButton
                  icon={allChangelogEntriesFolded ? ChevronsUpDown : ChevronsDownUp}
                  tooltip={allChangelogEntriesFolded ? "Expand all entries" : "Fold all entries"}
                  onClick={handleFoldExpandAllChangelog}
                  disabled={visibleChangelogEntries.length === 0}
                />
                <div className="flex items-center gap-2 cursor-pointer">
                  <Label htmlFor="changelog-view" className="text-xs text-muted-foreground cursor-pointer">Changes</Label>
                  <Switch
                    id="changelog-view"
                    checked={changelogView === "full"}
                    onCheckedChange={(checked) => setChangelogView(checked ? "full" : "changes")}
                    className="h-5 w-9 bg-muted data-checked:bg-primary rounded-full p-1 cursor-pointer border-transparent"
                  />
                  <Label htmlFor="changelog-view" className="text-xs text-muted-foreground cursor-pointer">Full</Label>
                </div>
              </div>
            }
          >
            {changelogView === "changes" ? (
              hasUnseenChangelog ? (
                <ChangelogEntryList entries={unseenChangelogEntries} onImageClick={handleChangelogImageClick} />
              ) : (
                <p className="text-xs text-muted-foreground">You&apos;re all caught up.</p>
              )
            ) : (
              <div className="max-h-96 overflow-y-auto pr-1">
                <ChangelogEntryList entries={CHANGELOG_ENTRIES} onImageClick={handleChangelogImageClick} />
              </div>
            )}
          </CollapsibleSection>
          <Separator />
          <CollapsibleSection title="Appearance" openAtom={isSettingsAppearanceOpenAtom}>
            <div className="flex items-center justify-between">
              <Label>Theme</Label>
              <Button variant="outline" size="sm" onClick={toggleTheme} className="cursor-pointer">
                {theme === "light" ? <><Moon className="h-4 w-4 mr-2" />Dark</> : <><Sun className="h-4 w-4 mr-2" />Light</>}
              </Button>
            </div>
            <div className="flex items-center justify-between">
              <div className="flex items-baseline gap-2">
                <Label htmlFor="transparent-ui">Transparent UI</Label>
                <span className="text-sm text-muted-foreground">
                  Useful for editing symbology on mobile
                </span>
              </div>

              <Switch
                id="transparent-ui"
                checked={isTransparentUi}
                className="cursor-pointer"
                onCheckedChange={setTransparentUi}
              />
            </div>
            {/* Color Theme — a sub-section of Appearance (light/dark lives right
                above it here). */}
            <div className="pt-1 space-y-2">
              <div className="flex items-baseline gap-2">
              <Label className="text-sm font-medium">Color Theme</Label>
              <p className="text-xs text-muted-foreground">
                Preset UI color palette/font/radius (<a href="https://tweakcn.com/" target="_blank" rel="noopener noreferrer" className="underline">tweakcn</a>, <a href="https://themux.vercel.app/shadcn-themes" target="_blank" rel="noopener noreferrer" className="underline">themux</a>, <a href="https://shadcnstudio.com/" target="_blank" rel="noopener noreferrer" className="underline">shadcnstudio</a>)
              </p>
              </div>
              <div className="flex gap-2">
                <div className="flex-[2] min-w-0">
                  <ColorThemeSelect />
                </div>
                <Button variant="outline" size="sm" className="flex-1 min-w-0 cursor-pointer" onClick={() => setShowThemeEditor(true)}>
                  Advanced Theme Editor
                </Button>
              </div>
            </div>
          </CollapsibleSection>
          <Separator />
          <CollapsibleSection title="Keyboard Shortcuts" openAtom={isSettingsKeyboardShortcutsOpenAtom} contentClassName="space-y-2 pt-2">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={KEYBOARD_SHORTCUTS_MARKDOWN_COMPONENTS}>
              {KEYBOARD_SHORTCUTS_MARKDOWN}
            </ReactMarkdown>
          </CollapsibleSection>
          <Separator />

          {!historicalMode && (
          <>
          <CollapsibleSection title="Visualization Modes" openAtom={isSettingsVisualizationModesOpenAtom} contentClassName="space-y-2 pt-2">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={VIZ_MODES_DESCRIPTION_MARKDOWN_COMPONENTS}>
              {VISUALIZATION_MODES_DESCRIPTION_MARKDOWN}
            </ReactMarkdown>
          </CollapsibleSection>
          <Separator />
          </>
          )}

          <CollapsibleSection title="Streaming Settings" openAtom={isSettingsStreamingOpenAtom} contentClassName="space-y-2 pt-2">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-medium">COG Streaming Settings</Label>
              <SegmentedToggle
                className="w-[160px]"
                value={useCogProtocolVsTitiler ? "cogprotocol" : "titiler"}
                onChange={(value) => setUseCogProtocolVsTitiler(value === "cogprotocol")}
                options={[
                  { value: "cogprotocol", label: "MapLibre" },
                  { value: "titiler", label: "Titiler" },
                ]}
              />
            </div>

            <div className="text-xs text-muted-foreground bg-muted/50 p-2 rounded-md">
              <p className="mb-1">
                <span className="font-semibold">MapLibre COG Protocol from Geomatico:</span> Direct COG client consumption.
                Faster and avoids overflooding Titiler, but may encounter CORS errors.
              </p>
              <p>
                <span className="font-semibold">Titiler:</span> Middleware service that fetches remote COG
                and streams TMS tiles.
              </p>
            </div>

            <div className="flex items-center justify-between pt-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="use-client-export">DTM Export without Titiler</Label>
                <span className="text-xs text-muted-foreground">
                  Browser range-reads and mosaics tiles/COGs directly, bypassing Titiler's server-side size limit
                </span>
              </div>
              <Switch
                id="use-client-export"
                checked={useClientExport}
                className="cursor-pointer"
                onCheckedChange={setUseClientExport}
              />
            </div>

            {!historicalMode && useCogProtocolVsTitiler && (
              <div className="flex items-center justify-between pt-2">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="high-res-terrain">High-Precision Elevation Quantization </Label>
                  <span className="text-xs text-muted-foreground">
                    Slower Streaming, Higher quantization steps (3.9mm vs 10cm) for COGs via Terrarium (vs TerrainRGB)
                  </span>
                </div>
                <Switch
                  id="high-res-terrain"
                  checked={highResTerrain}
                  className="cursor-pointer"
                  onCheckedChange={setHighResTerrain}
                />
              </div>
            )}

            <div className="flex items-center justify-between pt-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="ge-hidpi-tiles">HiDPI Google Earth Tiles</Label>
                <span className="text-xs text-muted-foreground">
                  Slower: builds each Google Earth Historical tile from one level finer, four times the fetches, so it is sharp away from the equator and on HiDPI screens
                </span>
              </div>
              <Switch
                id="ge-hidpi-tiles"
                checked={geHiDpiTiles}
                className="cursor-pointer"
                onCheckedChange={setGeHiDpiTiles}
              />
            </div>

            <div className="flex items-center justify-between pt-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="cache-viz-tiles">Cache Computed Viz-Mode Tiles</Label>
                <span className="text-xs text-muted-foreground">
                  Keeps finished Slope-and-More / detector tiles in memory (up to ~96MB) so re-toggling a mode is instant instead of recomputing
                </span>
              </div>
              <Switch
                id="cache-viz-tiles"
                checked={cacheVizTiles}
                className="cursor-pointer"
                onCheckedChange={setCacheVizTiles}
              />
            </div>

            <div className="flex items-center justify-between pt-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="native-terrain-drape">Native Terrain Draping</Label>
                <span className="text-xs text-muted-foreground">
                  Live Phong and Matcap are draped on 3D terrain by MapLibre itself (an experimental MapLibre API). Turn off to use the previous drape if they look wrong
                </span>
              </div>
              <Switch
                id="native-terrain-drape"
                checked={nativeTerrainDrape}
                className="cursor-pointer"
                onCheckedChange={setNativeTerrainDrape}
              />
            </div>
              
            <div className="flex gap-2">
              <Label className="flex-1 min-w-0" htmlFor="titiler-endpoint">Titiler Endpoint</Label>
              <Input className="flex-2 min-w-0 cursor-text" id="titiler-endpoint" type="text" placeholder="https://titiler.xyz" value={titilerEndpoint} onChange={(e) => setTitilerEndpoint(e.target.value)} />
            </div>

            <div className="space-y-2 pt-1">
              <div className="flex items-center gap-2">
                <Label className="flex-1 min-w-0" htmlFor="cesium-detail">Cesium terrain detail</Label>
                <span className="text-sm tabular-nums font-medium w-8 text-right">
                  {cesiumDetailOffset > 0 ? "+" : ""}{cesiumDetailOffset}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums w-24 text-right">
                  {4 ** Math.max(0, cesiumDetailOffset)} req/tile
                </span>
              </div>
              <Slider
                id="cesium-detail"
                min={-4}
                max={4}
                step={1}
                origin={0}
                value={[cesiumDetailOffset]}
                onValueChange={(v) => setCesiumDetailOffset(Math.max(-4, Math.min(4, Array.isArray(v) ? v[0] : v)))}
                className="cursor-pointer"
              />
              <p className="text-xs text-muted-foreground">
                Quantized mesh is adaptively tessellated, so a tile carries however many vertices the terrain
                needed rather than one per pixel — matching the tile width alone gave 436 vertices for 65 536
                pixels, which is what made it look faceted. <b>+1</b> (the default) is the first value that
                resolves real terrain. Each further step is 4× the requests, and only helps where the asset has
                data that deep; negative values trade detail for fewer requests.
              </p>
            </div>
          </CollapsibleSection>


          <Separator />
          <CollapsibleSection title="Browser Local Storage Persistence" openAtom={isSettingsStoragePersistenceOpenAtom} contentClassName="space-y-4 pt-2">
            <div className="space-y-2">
              <Label className="text-sm font-medium">Local COG Files</Label>
              <div className="flex items-center justify-between">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="persist-local-cogs" className="sr-only">Remember local COG files between sessions</Label>
                  <span className="text-xs text-muted-foreground">
                    {opfsSupported
                      ? "Remember local COG files between sessions — copies picked local COG files into this browser's private storage (OPFS) so you don't need to re-pick them after a reload."
                      : "Not supported in this browser — local COG files will always need re-picking after a reload."}
                  </span>
                </div>
                <Switch
                  id="persist-local-cogs"
                  checked={persistLocalCogs}
                  disabled={!opfsSupported}
                  className="cursor-pointer"
                  onCheckedChange={setPersistLocalCogs}
                />
              </div>
              {opfsSupported && opfsSummary && (
                <div className="flex items-center justify-between text-xs text-muted-foreground bg-muted/50 p-2 rounded-md">
                  <span>
                    {opfsSummary.count === 0
                      ? "No local COG files persisted yet"
                      : `${opfsSummary.count} file${opfsSummary.count === 1 ? "" : "s"} persisted — ${formatBytes(opfsSummary.bytes)}${opfsSummary.quotaBytes ? ` (browser storage quota for this site: ~${formatBytes(opfsSummary.quotaBytes)}, shared with everything else this site stores)` : ""}`}
                  </span>
                  {opfsSummary.count > 0 && (
                    <Button variant="ghost" size="sm" className="h-6 p-4 cursor-pointer text-muted-foreground hover:bg-transparent hover:text-destructive border hover:border-destructive" onClick={handleClearPersistedCogs}>
                      <Trash2 className="h-3 w-3 mr-1" /> Clear
                    </Button>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label className="text-sm font-medium">Vector Layers (TerraDraw)</Label>
              <div className="flex items-center justify-between">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="persist-vector-layers" className="sr-only">Remember drawn/imported layers between sessions</Label>
                  <span className="text-xs text-muted-foreground">
                    {opfsSupported
                      ? "Remember drawn/imported layers between sessions — copies drawn and imported vector layers (Tools: Drawing) into this browser's private storage (OPFS) so they survive a reload."
                      : "Not supported in this browser — drawn/imported layers will always be lost on a reload."}
                  </span>
                </div>
                <Switch
                  id="persist-vector-layers"
                  checked={persistVectorLayers}
                  disabled={!opfsSupported}
                  className="cursor-pointer"
                  onCheckedChange={setPersistVectorLayers}
                />
              </div>
              {opfsSupported && opfsVectorSummary && (
                <div className="flex items-center justify-between text-xs text-muted-foreground bg-muted/50 p-2 rounded-md">
                  <span>
                    {opfsVectorSummary.count === 0
                      ? "No vector layers persisted yet"
                      : `${opfsVectorSummary.count} layer${opfsVectorSummary.count === 1 ? "" : "s"} persisted — ${formatBytes(opfsVectorSummary.bytes)}${opfsVectorSummary.quotaBytes ? ` (browser storage quota for this site: ~${formatBytes(opfsVectorSummary.quotaBytes)}, shared with everything else this site stores)` : ""}`}
                  </span>
                  {opfsVectorSummary.count > 0 && (
                    <Button variant="ghost" size="sm" className="h-6 p-4 cursor-pointer text-muted-foreground hover:bg-transparent hover:text-destructive border hover:border-destructive" onClick={handleClearPersistedVectorLayers}>
                      <Trash2 className="h-3 w-3 mr-1" /> Clear
                    </Button>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label className="text-sm font-medium">Bookmarks</Label>
              <span className="text-xs text-muted-foreground block">
                Your bookmarks (the Bookmarks section, Save View) are kept in this browser's localStorage, always; that section's Export writes them to a file to move or back them up.
              </span>
              <div className="flex items-center justify-between text-xs text-muted-foreground bg-muted/50 p-2 rounded-md">
                <span>
                  {bookmarks.length === 0
                    ? "No bookmarks saved yet"
                    : `${bookmarks.length} bookmark${bookmarks.length === 1 ? "" : "s"}, ${bookmarkViews} view${bookmarkViews === 1 ? "" : "s"} — ${formatBytes(bookmarksBytes)}`}
                </span>
                {bookmarks.length > 0 && (
                  <Button variant="ghost" size="sm" className="h-6 p-4 cursor-pointer text-muted-foreground hover:bg-transparent hover:text-destructive border hover:border-destructive" onClick={handleClearBookmarks}>
                    <Trash2 className="h-3 w-3 mr-1" /> Clear
                  </Button>
                )}
              </div>
            </div>
          </CollapsibleSection>

          <Separator />
          <CollapsibleSection title="Beta" openAtom={isSettingsBetaOpenAtom} contentClassName="space-y-4 pt-2">
            {!historicalMode && (
            <>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">Tells (Mound Candidates) Detection</h4>
                <div className="flex items-center gap-2">
                  <Label htmlFor="tells-beta" className="text-xs font-normal text-muted-foreground">Beta</Label>
                  <Switch
                    id="tells-beta"
                    checked={state.tellsBeta}
                    className="cursor-pointer"
                    onCheckedChange={(checked) => setState({ tellsBeta: checked })}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Computes a <span className="font-semibold text-foreground">Difference-of-Gaussians of the LRM</span>{" "}
                (DoG-of-LRM) as the primary bump signal, keeps only its local maxima
                (non-maximum suppression scaled to the configured tell size), then vetoes
                candidates that fail any of three shape filters: <span className="font-semibold text-foreground">Blobness</span>{" "}
                (structure-tensor peak/pit detector), <span className="font-semibold text-foreground">Plan Curvature / Divergence</span>{" "}
                (rejects saddles and ridges where flow diverges outward across contours), and{" "}
                <span className="font-semibold text-foreground">Det-Hessian</span> (rejects saddle points, keeps bowl/dome shapes).
              </p>
            </div>

            <Separator />
            </>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">Image Georeferencer</h4>
                <div className="flex items-center gap-2">
                  <Label htmlFor="georef-beta" className="text-xs font-normal text-muted-foreground">Beta</Label>
                  <Switch
                    id="georef-beta"
                    checked={state.georefBeta}
                    className="cursor-pointer"
                    onCheckedChange={(checked) => setState({ georefBeta: checked })}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Place a plain PNG or JPEG (a figure, a scan, a plan) on the map from
                point pairs clicked on the image and on the map (Tools section), then
                keep it as a basemap overlay. Local images are stored with the
                persisted local files below.
              </p>
            </div>

            <Separator />

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <h4 className="text-sm font-semibold min-w-0 break-words">Poster export</h4>
                <div className="flex items-center gap-2 shrink-0">
                  <Label htmlFor="poster-beta" className="text-xs font-normal text-muted-foreground">Beta</Label>
                  <Switch
                    id="poster-beta"
                    checked={state.posterBeta}
                    className="cursor-pointer"
                    onCheckedChange={(checked) => setState({ posterBeta: checked })}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Adds <span className="font-semibold text-foreground">Poster</span> to the Snapshot
                menu (Download and Snapshot): pick a paper size, place a frame on the map, type a
                title, and save a print-resolution PNG or PDF with the title, the coordinates, the
                scale and the credits of the sources shown. Drawn top-down, north up.
              </p>
            </div>

            <Separator />

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">Saved views: AT Protocol, Dropbox, Google Drive</h4>
                <div className="flex items-center gap-2">
                  <Label htmlFor="atproto-beta" className="text-xs font-normal text-muted-foreground">Beta</Label>
                  <Switch
                    id="atproto-beta"
                    checked={atprotoBeta}
                    className="cursor-pointer"
                    onCheckedChange={(checked) => setAtprotoBeta(checked)}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Adds <span className="font-semibold text-foreground">Save view</span> to the Share
                dialog: sign in with a Bluesky or other AT Protocol account, and the current view is
                written as one public record of your own account, with a short link
                (<code>?view=at/…</code>) that anyone opens without signing in. No server of this
                app is involved; API keys are never part of the record. Dropbox and Google Drive
                tabs save the view as a file in your own storage instead, where this copy of the app
                is registered with them.
              </p>
            </div>

            <Separator />

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">Tile service URLs</h4>
                <div className="flex items-center gap-2">
                  <Label htmlFor="tile-urls-beta" className="text-xs font-normal text-muted-foreground">Beta</Label>
                  <Switch
                    id="tile-urls-beta"
                    checked={tileUrlsBeta}
                    className="cursor-pointer"
                    onCheckedChange={(checked) => setTileUrlsBeta(checked)}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Lists, in the <span className="font-semibold text-foreground">Tile service</span> section below,
                the tile addresses that draw the current view from a Terrain Viewer tile service: each terrain
                mode, the modes blended, the terrain as quantized mesh (Cesium), the basemap and the old maps,
                each with a copy button, to paste into QGIS, Cesium or a desktop 3D app.
              </p>
            </div>

            <Separator />

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <h4 className="text-sm font-semibold min-w-0 break-words">GPU compute for relief modes (beta)</h4>
                <SegmentedToggle
                  value={reliefCompute}
                  onChange={setReliefCompute}
                  className="shrink-0"
                  options={[
                    { value: "cpu", label: "CPU" },
                    { value: "webgl2", label: "WebGL 2" },
                    { value: "webgpu", label: "WebGPU" },
                  ]}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Where the tiles of <span className="font-semibold text-foreground">Sky View Factor</span>,{" "}
                <span className="font-semibold text-foreground">Openness</span>,{" "}
                <span className="font-semibold text-foreground">Local Dominance</span> and{" "}
                <span className="font-semibold text-foreground">Hard Shadows</span> are computed: on the CPU
                (the default, in background workers), or on the graphics card with WebGL 2 or WebGPU.
                The graphics card computes the same values in 32-bit numbers (within 1/256 of a tile unit
                of the CPU's; shadow edges can move by a pixel). A browser without the chosen path
                computes on the CPU. The other modes are not affected.
              </p>
            </div>

          </CollapsibleSection>

          <Separator />
          {/* One section, two parts: the service the desktop app runs on this
              computer (desktop app only: the website shows nothing about it),
              and the client settings both share. */}
          <CollapsibleSection title="Tile service" openAtom={isSettingsTileServiceOpenAtom} contentClassName="space-y-4 pt-2">
            {isDesktopApp && (
              <>
                <div className="space-y-2 min-w-0">
                  <h4 className="text-sm font-semibold">Service (desktop app)</h4>
                  <DesktopTileServiceSettings />
                </div>
                <Separator />
              </>
            )}
            <div className="space-y-2 min-w-0">
              <h4 className="text-sm font-semibold">Client</h4>
              <TileServiceSettings state={state} />
            </div>
          </CollapsibleSection>

          <Separator />
          <CollapsibleSection
            title="API Keys"
            openAtom={isSettingsApiKeysOpenAtom}
            contentClassName="space-y-4 pt-2"
            headerExtra={
              <div className="flex items-center gap-2 cursor-pointer">
                <Label htmlFor="api-keys-view" className="text-xs text-muted-foreground cursor-pointer">One per key</Label>
                <Switch
                  id="api-keys-view"
                  checked={apiKeysViewMode === "batch"}
                  onCheckedChange={(checked) => handleApiKeysViewModeChange(checked ? "batch" : "individual")}
                  className="h-5 w-9 bg-muted data-checked:bg-primary rounded-full p-1 cursor-pointer border-transparent"
                />
                <Label htmlFor="api-keys-view" className="text-xs text-muted-foreground cursor-pointer">Batch</Label>
              </div>
            }
          >
            {apiKeysViewMode === "batch" ? (
              <div className="space-y-2">
                <Label htmlFor="batch-keys">API Keys (one per line: key=value)</Label>
                <JsonEditor
                  language="properties"
                  value={batchApiKeys}
                  onChange={setBatchApiKeys}
                  // One row per provider, plus room to paste a block with a
                  // blank line or a stray comment in it. Six providers no
                  // longer fit in five rows.
                  rows={8}
                />
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <Label htmlFor="mapbox-key">Mapbox Access Token</Label>
                  <PasswordInput
                    id="mapbox-key"
                    value={mapboxKey}
                    onChange={(e) => setMapboxKey(e.target.value)}
                    className="cursor-text"
                  />
                </div>

                {/* MapTiler is the one key here used only by a terrain (DEM)
                    source, never a basemap — Mapbox/HERE/Planet/Google below
                    are all needed for basemap options too (some of them
                    specifically FOR historical basemaps), so they stay. */}
                {!historicalMode && (
                <div className="space-y-2">
                  <Label htmlFor="maptiler-key">MapTiler API Key</Label>
                  <PasswordInput
                    id="maptiler-key"
                    value={maptilerKey}
                    onChange={(e) => setMaptilerKey(e.target.value)}
                    className="cursor-text"
                  />
                </div>
                )}

                <div className="space-y-2">
                  <Label htmlFor="here-key">HERE Maps API Key</Label>
                  <PasswordInput
                    id="here-key"
                    value={hereKey}
                    onChange={(e) => setHereKey(e.target.value)}
                    className="cursor-text"
                  />
                  <p className="text-xs text-muted-foreground">
                    Unlocks HERE Satellite as a Basemap option — hidden until set.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="planet-key">Planet API Key</Label>
                  <PasswordInput
                    id="planet-key"
                    value={planetKey}
                    onChange={(e) => setPlanetKey(e.target.value)}
                    className="cursor-text"
                  />
                  <p className="text-xs text-muted-foreground">
                    Unlocks Planet Monthly Mosaics as a historical Basemap option — hidden until set. Also signs the per-scene tiles of the Planet STAC search.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="planet-access-token">Planet access token (STAC search)</Label>
                  <PasswordInput
                    id="planet-access-token"
                    value={planetAccessToken}
                    onChange={(e) => setPlanetAccessToken(e.target.value)}
                    className="cursor-text"
                  />
                  <p className="text-xs text-muted-foreground">
                    Planet's STAC API (api.planet.com/x/data) only takes an OpenID token, not the API key: <code>pip install planet</code>, <code>planet auth login</code>, then paste the output of <code>planet auth print-access-token</code> (eyJ…). It expires after about 2 h 20; paste a fresh one then.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="protomaps-key">Protomaps API Key</Label>
                  <PasswordInput
                    id="protomaps-key"
                    value={protomapsKey}
                    onChange={(e) => setProtomapsKey(e.target.value)}
                    className="cursor-text"
                  />
                  <p className="text-xs text-muted-foreground">
                    For the trees of Bring Your Own Data, Landmarks (Protomaps tiles). A free key is at{" "}
                    <a href="https://protomaps.com/account" target="_blank" rel="noopener noreferrer" className="underline">protomaps.com/account</a>.
                  </p>
                </div>


                <div className="space-y-2">
                  <Label htmlFor="cesium-ion-key">Cesium ion Access Token</Label>
                  <PasswordInput
                    id="cesium-ion-key"
                    value={cesiumIonKey}
                    onChange={(e) => setCesiumIonKey(e.target.value)}
                    className="cursor-text"
                  />
                  <p className="text-xs text-muted-foreground">
                    Unlocks Cesium World Terrain (and any ion terrain asset) as a Terrain source — hidden until set.
                    Every ion asset is 401 without a token; a free one is at{" "}
                    <a href="https://ion.cesium.com/tokens" target="_blank" rel="noopener noreferrer" className="underline">ion.cesium.com/tokens</a>.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="sh-instance-id">Copernicus Sentinel Hub instance id</Label>
                  <PasswordInput
                    id="sh-instance-id"
                    value={shInstanceId}
                    onChange={(e) => setShInstanceId(e.target.value)}
                    className="cursor-text"
                  />
                  <p className="text-xs text-muted-foreground">
                    Loads Copernicus Data Space scenes (Sentinel-2 true colour by date) from the catalogue search, and lists your configuration's layers in Add Basemap (WMTS). Free with a Copernicus Data Space account: create a configuration in the{" "}
                    <a href="https://shapps.dataspace.copernicus.eu/dashboard/#/configurations" target="_blank" rel="noopener noreferrer" className="underline">Sentinel Hub dashboard</a>{" "}
                    and copy its id. Kept in this browser; saved and shared layers carry a placeholder instead. See{" "}
                    <a href="/docs/features/api-keys/" target="_blank" rel="noopener noreferrer" className="underline">API keys</a>.
                  </p>
                </div>

                <MeteoFranceKeyField />

              </>
            )}

            {/* Not a key, but kept with them: an address this browser reads a
                provider through. Shown in both views (the batch editor only
                holds keys); its explanation is on hover, on the label and the
                field. */}
            <div className="space-y-2">
              <div className="flex items-center gap-1 min-w-0">
                <Tooltip>
                  <TooltipTrigger delay={0} render={<Label htmlFor="gliht-base-url" className="min-w-0 cursor-help">G-LiHT proxy</Label>} />
                  <TooltipContent className="max-w-[min(360px,90vw)]">
                    <p>{glihtHelp}</p>
                  </TooltipContent>
                </Tooltip>
                {glihtBaseUrl !== GLIHT_DEFAULT_BASE && (
                  <TooltipIconButton icon={RotateCcw} tooltip={`Back to the default, ${GLIHT_DEFAULT_BASE}`} onClick={() => setGlihtBaseUrl(GLIHT_DEFAULT_BASE)} className="h-6 w-6" />
                )}
              </div>
              <Tip content={glihtHelp}><Input
                id="gliht-base-url"
                type="text"
                className="cursor-text"
                placeholder="empty: https://glihtdata.gsfc.nasa.gov directly"
                value={glihtBaseUrl}
                onChange={(e) => setGlihtBaseUrl(e.target.value.trim())}
              /></Tip>
            </div>
          </CollapsibleSection>
          <Separator />
          <CollapsibleSection title="Map bounds constraints" openAtom={isSettingsMapBoundsOpenAtom}>
            <p className="text-xs text-muted-foreground">
              Constrains panning/zooming to a bounding box, kept in this browser (not in links).
              Union, the default, fences to everything shown: the terrain where a terrain mode
              is drawn, the raster basemap when it is on, raster and vector overlays and
              drawings. A source with no bounds in its metadata (Mapterhorn, the built-in
              basemaps) is worldwide: as soon as one is shown there is no fence.
              Intersection fences each view to the overlap of what it shows (a worldwide layer
              drops out, so a COG over Mapterhorn fences to the COG), then takes in every view;
              layers that do not overlap fall back to their union. "Terrain"/"Raster" fence to
              that source, widened to the overlays. A view already outside a new fence widens
              it instead of being snapped back.
            </p>
            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Smart bounds zoom:</span> clicking a
              source's name (Terrain Source / Basemap Source lists) only flies to its bounds when
              they're fully inside the current viewport or fully disjoint from it — a world-covering
              basemap or a partially-overlapping COG preserves your camera viewport instead of
              yanking your context away.
            </p>
            <div className="space-y-1">
              <Label>Mode</Label>
              <Select
                value={mapBounds.mode}
                onValueChange={(value) => setMapBounds({ mode: value as MaxBoundsMode })}
                items={{
                  none: "None",
                  terrain: "Terrain Source Bounds",
                  raster: "Raster Basemap Bounds",
                  union: "Union (everything shown)",
                  intersection: "Intersection (overlap of what is shown)",
                  custom: "Custom (WSNE)",
                }}
              >
                <SelectTrigger className="w-full cursor-pointer">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MAX_BOUNDS_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {{
                        none: "None",
                        terrain: "Terrain Source Bounds",
                        raster: "Raster Basemap Bounds",
                        union: "Union (everything shown)",
                        intersection: "Intersection (overlap of what is shown)",
                        custom: "Custom (WSNE)",
                      }[mode]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {mapBounds.mode !== "none" && (
              <div className="space-y-1">
                <Label htmlFor="max-bounds-buffer">Buffer (degrees)</Label>
                <Input
                  id="max-bounds-buffer"
                  type="number"
                  step="0.01"
                  min="0"
                  value={mapBounds.buffer}
                  onChange={(e) => setMapBounds({ buffer: Number.parseFloat(e.target.value) || 0 })}
                  className="cursor-text"
                />
              </div>
            )}
            {mapBounds.mode === "custom" && (
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="max-bounds-west">West</Label>
                  <Input id="max-bounds-west" type="number" value={mapBounds.west} onChange={(e) => setMapBounds({ west: Number.parseFloat(e.target.value) || 0 })} className="cursor-text" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="max-bounds-south">South</Label>
                  <Input id="max-bounds-south" type="number" value={mapBounds.south} onChange={(e) => setMapBounds({ south: Number.parseFloat(e.target.value) || 0 })} className="cursor-text" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="max-bounds-east">East</Label>
                  <Input id="max-bounds-east" type="number" value={mapBounds.east} onChange={(e) => setMapBounds({ east: Number.parseFloat(e.target.value) || 0 })} className="cursor-text" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="max-bounds-north">North</Label>
                  <Input id="max-bounds-north" type="number" value={mapBounds.north} onChange={(e) => setMapBounds({ north: Number.parseFloat(e.target.value) || 0 })} className="cursor-text" />
                </div>
              </div>
            )}
          </CollapsibleSection>
          <Separator />
          <CollapsibleSection title="Camera" openAtom={isSettingsCameraOpenAtom}>
            <p className="text-xs text-muted-foreground">
              Kept in this browser (not in links), applied to every view. A keyframe animation
              plays its own field of view and comes back to this one when it stops.
            </p>
            <div className="space-y-1">
              <Label htmlFor="camera-vfov">Vertical field of view (degrees)</Label>
              <div className="flex gap-2 min-w-0">
                <CommitNumberInput
                  id="camera-vfov"
                  step="0.1"
                  min={VERTICAL_FOV_MIN}
                  max={VERTICAL_FOV_MAX}
                  value={Number(verticalFov.toFixed(2))}
                  onCommit={(n) => setVerticalFov(clampVerticalFov(n))}
                />
                <Button variant="outline" size="sm" className="cursor-pointer shrink-0" disabled={Math.abs(verticalFov - DEFAULT_VERTICAL_FOV) < 1e-3} onClick={() => setVerticalFov(DEFAULT_VERTICAL_FOV)}>
                  Reset ({DEFAULT_VERTICAL_FOV.toFixed(2)})
                </Button>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 min-w-0">
              <Tooltip>
                <TooltipTrigger delay={0} render={<Label htmlFor="camera-narrow-lens-tiles" className="min-w-0 cursor-help">Sharper terrain when looking along the ground</Label>} />
                <TooltipContent className="max-w-[min(360px,90vw)]">
                  Close to the horizon (a pitch over about 80°), or with a field of view under{" "}
                  {DEFAULT_VERTICAL_FOV.toFixed(2)}°, a tilted map gets coarse tiles: blurred imagery, flattened
                  relief. This loads finer ones. It costs more tiles and graphics memory: about 130 MB
                  more per view at 85°, up to 300 MB with a narrow lens. Up to 60° pitch at the default
                  field of view it changes nothing.
                </TooltipContent>
              </Tooltip>
              <Switch
                id="camera-narrow-lens-tiles"
                checked={narrowLensTiles}
                className="cursor-pointer shrink-0"
                onCheckedChange={setNarrowLensTiles}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="camera-max-pitch">Max pitch (degrees)</Label>
              <div className="flex gap-2 min-w-0">
                <CommitNumberInput
                  id="camera-max-pitch"
                  step="1"
                  min={MAX_PITCH_MIN}
                  max={MAX_PITCH_MAX}
                  value={maxPitch}
                  onCommit={(n) => setMaxPitch(clampMaxPitch(n))}
                />
                <Button variant="outline" size="sm" className="cursor-pointer shrink-0" disabled={maxPitch === DEFAULT_MAX_PITCH} onClick={() => setMaxPitch(DEFAULT_MAX_PITCH)}>
                  Reset ({DEFAULT_MAX_PITCH})
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                3D and globe only (2D stays top-down). Past 90 the camera can look up from below
                the point it orbits: experimental, see the docs for what does not follow.
              </p>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <Label htmlFor="camera-under-terrain" className="cursor-pointer min-w-0">Allow the camera under the terrain</Label>
                <Switch
                  id="camera-under-terrain"
                  checked={cameraUnderTerrain}
                  className="cursor-pointer shrink-0"
                  onCheckedChange={setCameraUnderTerrain}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Experimental. The camera can go into and below the ground (caves, overhangs, looking up past
                90° pitch); the terrain is then drawn from both sides. Off, MapLibre keeps the camera above it
                and the next move lifts it back out.
              </p>
            </div>
          </CollapsibleSection>
          <Separator />
          <CollapsibleSection title="Save Project Preset" openAtom={isSettingsSaveProjectOpenAtom}>
            <p className="text-xs text-muted-foreground">
              Copies the current view/sources/viz settings as a project-preset JSON snippet you can
              paste into lib/projects.json (as a new top-level key) to make it loadable via
              <code className="mx-1 bg-muted px-1 rounded">?project=your-id</code>.
            </p>
            <div className="flex gap-2">
              <div className="flex-1 space-y-1">
                <Label htmlFor="project-id">Project ID</Label>
                <Input id="project-id" type="text" placeholder="my-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="cursor-text" />
              </div>
              <div className="flex-1 space-y-1">
                <Label htmlFor="project-name">Project Name</Label>
                <Input id="project-name" type="text" placeholder="My Project" value={projectName} onChange={(e) => setProjectName(e.target.value)} className="cursor-text" />
              </div>
            </div>
            <Button onClick={handleCopyProjectJson} className="cursor-pointer w-full" variant="outline">
              {projectCopied ? "Copied!" : "Copy Project JSON"}
            </Button>
          </CollapsibleSection>
          <Separator />
          <CollapsibleSection title="Resources: MapLibre, Libraries and References" openAtom={isSettingsResourcesOpenAtom}>
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={RESOURCE_LINKS_MARKDOWN_COMPONENTS}>
              {RESOURCES_MAPLIBRE_MARKDOWN}
            </ReactMarkdown>
          </CollapsibleSection>

        </div>
      </DialogContent>

      {/* Changelog image lightbox — a plain portal-to-body overlay, not a
          nested Base UI Dialog (see the state/handlers above for why). Plain
          img at near-viewport size instead of a gallery/carousel: each
          screenshot/gif already sits next to its own caption in the TL;DR
          list it was clicked from, so there's no separate multi-image
          browsing need. */}
      {lightboxImage && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onClick={handleLightboxOverlayClick}
        >
          <div ref={lightboxContentRef} className="rounded-lg overflow-hidden">
            <img
              src={lightboxImage.src}
              alt={lightboxImage.alt}
              // No w-full/h-full (that forced a fixed-box + letterbox layout
              // before) — width/height "auto" render the image at its native
              // size, only capped (never upscaled) by max-width/max-height,
              // so this box (sized to fit its own content) always hugs the
              // image with no bars.
              style={{ width: "auto", height: "auto", maxWidth: "90vw", maxHeight: "90vh" }}
              className="block"
              onError={fallbackToOnline}
            />
          </div>
        </div>,
        document.body,
      )}

      {showThemeEditor && (
        <ThemeEditorPanel
          onClose={() => setShowThemeEditor(false)}
          onSaveTheme={handleSaveTheme}
          onModeChange={handleModeChange}
          presetGroups={PRESET_GROUPS}
          onLoadPreset={handleLoadPreset}
        />
      )}
    </Dialog >
  )
}

/** A number field that commits on blur or Enter, not on every keystroke: a
 *  clamped setting (max pitch 60 to 180) would otherwise snap "1" of "120"
 *  up to 60 before the rest is typed. */
function CommitNumberInput({ id, value, onCommit, step, min, max }: { id: string; value: number; onCommit: (n: number) => void; step: string; min: number; max: number }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft == null) return
    const n = Number.parseFloat(draft)
    if (Number.isFinite(n)) onCommit(n)
    setDraft(null)
  }
  return (
    <Input
      id={id}
      type="number"
      step={step}
      min={min}
      max={max}
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") commit() }}
      className="cursor-text flex-1 min-w-0"
    />
  )
}
