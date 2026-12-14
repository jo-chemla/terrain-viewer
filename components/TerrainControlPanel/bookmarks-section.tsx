import type { AppState, SetAppState } from "@/lib/app-state"
import type React from "react"
import { useState, useCallback, useRef, useMemo, useEffect, lazy, Suspense } from "react"
import { useAtom, useAtomValue } from "jotai"
import { v4 as uuidv4 } from "uuid"
import {
  Bookmark as BookmarkIcon, Trash2, Pencil, Images, Upload, Download as DownloadIcon, ImageOff, Plus, ChevronDown,
  ChevronsDownUp, ChevronsUpDown, Edit, List, LayoutGrid, Star, HardDrive, Cloud, CloudUpload, Loader2, ExternalLink, Link, Check,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Toggle } from "@/components/ui/toggle"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"
import { track } from "@/lib/analytics"
import type { MapRef } from "react-map-gl/maplibre"
import { Section, TooltipButton, TooltipIconButton } from "./controls-components"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  bookmarksAtom, activeBookmarkProjectIdAtom, activeBookmarkIdAtom, restoreBookmark, exportBookmarksJson,
  mergeImportedBookmarks, summarizeActiveVizModes, type Bookmark, bookmarkClickProps, bookmarkHref, applyViewSearch } from "@/lib/bookmarks"
import { modeShareUrl } from "@/lib/mode-share-url"
import { pushToast } from "@/components/ui/toast"
import { bookmarksListHeightAtom, collapsedBookmarkGroupsAtom, bookmarksViewModeAtom, bookmarksFoldsOpenAtom, atprotoBetaEnabledAtom } from "@/lib/settings-atoms"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { reverseGeocodeLabel } from "@/lib/geocode"
import { captureBookmarkThumbnail } from "@/lib/controls-utils"
import { BookmarksGalleryModal } from "./bookmarks-gallery-modal"
import { PRESET_BOOKMARKS, restorePreset, type PresetBookmark } from "@/lib/preset-bookmarks"
import { RenameField, ViewRow } from "./view-row"

// The Remote group and the save-to-remote menu carry the providers' code
// (AT Protocol, Dropbox, Google Drive): loaded when first shown.
const RemoteBookmarksGroup = lazy(() => import("./remote-bookmarks"))
const SaveToRemoteMenu = lazy(() => import("./remote-bookmarks").then((m) => ({ default: m.SaveToRemoteMenu })))

/** ?openSections= / ?scrollTo= values that named the saved views before
 *  they joined the Bookmarks section: they open its Remote group. */
export const REMOTE_BOOKMARKS_ALIASES = ["savedViews", "remoteBookmarks", "cloudStorage"]

// "Save to remote" on a local bookmark (edit mode, saved views beta): a
// popover listing the providers signed in to. A child is saved under its
// project's name and its own.
const SaveToRemoteButton: React.FC<{ bookmark: Bookmark }> = ({ bookmark: b }) => {
  const beta = useAtomValue(atprotoBetaEnabledAtom)
  const bookmarks = useAtomValue(bookmarksAtom)
  const [open, setOpen] = useState(false)
  if (!beta) return null
  const parent = b.parentId ? bookmarks.find((x) => x.id === b.parentId) : undefined
  // A project restores as its first child (handleRestore below): save that.
  const target = !b.parentId ? (bookmarks.find((x) => x.parentId === b.id) ?? b) : b
  const title = parent ? `${parent.name} — ${b.name}` : b.name
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          delay={0}
          render={
            <PopoverTrigger
              render={
                <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 cursor-pointer" aria-label="Save to remote">
                  <CloudUpload className="h-4 w-4" />
                </Button>
              }
            />
          }
        />
        <TooltipContent><p>Save to remote (Bluesky, Dropbox, Drive): a link anyone opens</p></TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-64">
        {open && (
          <Suspense fallback={<Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}>
            <SaveToRemoteMenu title={title} search={target.search} thumb={target.thumb} onDone={() => setOpen(false)} />
          </Suspense>
        )}
      </PopoverContent>
    </Popover>
  )
}

// A single read-only "starter" viewpoint (see lib/preset-bookmarks.ts) — same
// thumbnail-left/name-right shape as a real BookmarkRow, minus every
// editing/dragging affordance, since these aren't part of the user's own
// bookmarksAtom list. A preset made after someone's work (credit) carries a
// small link to the original at the right, outside the restore button.
const PresetBookmarkRow: React.FC<{ preset: PresetBookmark; onRestore: (b: Bookmark) => void }> = ({ preset, onRestore }) => (
  <div className="flex w-full items-center gap-1 min-w-0 rounded-md hover:bg-muted/50">
    <Tooltip>
      <TooltipTrigger
        delay={0}
        render={
          <button
            {...bookmarkClickProps(preset, onRestore)}
            className="flex flex-1 items-center gap-2 min-w-0 rounded-md p-0.5 text-left cursor-pointer"
          >
            <span className="h-10 w-16 shrink-0 overflow-hidden rounded bg-muted flex items-center justify-center text-muted-foreground">
              {preset.thumb ? <img src={preset.thumb} alt="" className="h-full w-full object-cover" /> : <ImageOff className="h-3.5 w-3.5" />}
            </span>
            <span className="flex-1 min-w-0 truncate text-sm">{preset.name}</span>
          </button>
        }
      />
      <TooltipContent><p>{`Load "${preset.name}"`}</p>{preset.credit && <p className="opacity-80">{preset.credit.label}</p>}</TooltipContent>
    </Tooltip>
    {preset.credit && (
      <Tooltip>
        <TooltipTrigger
          delay={0}
          render={
            <a
              href={preset.credit.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={preset.credit.label}
              className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          }
        />
        <TooltipContent><p>{preset.credit.label}</p></TooltipContent>
      </Tooltip>
    )}
  </div>
)

// One tile of the sidebar's GRID view (bookmarksViewModeAtom = "grid") — the
// same thumbnail-on-top/name-below card shape as the gallery modal's
// BookmarkCard, shrunk to sidebar width and stripped of every editing
// affordance (rename/delete/drag stay list-view/gallery concerns). Clicking
// anywhere restores, via the exact same handleRestore the list rows use.
const BookmarkGridTile: React.FC<{
  bookmark: Bookmark
  /** Name of the project this view belongs to — display-only, shown as a
   *  smaller muted line above the view's own name (same as the gallery
   *  modal's flattened cards). */
  parentName?: string
  isActive: boolean
  onRestore: (b: Bookmark) => void
}> = ({ bookmark: b, parentName, isActive, onRestore }) => (
  <Tooltip>
    <TooltipTrigger
      delay={0}
      render={
        <button
          {...bookmarkClickProps(b, onRestore)}
          className={cn(
            "overflow-hidden rounded-md border text-left cursor-pointer transition-colors hover:border-foreground/40",
            isActive && "border-2 border-primary",
          )}
        >
          <div className="aspect-[16/10] w-full bg-muted">
            {b.thumb ? (
              <img src={b.thumb} alt="" className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                <ImageOff className="h-4 w-4" />
              </div>
            )}
          </div>
          <div className="px-1.5 py-1">
            {parentName && <div className="truncate text-[10px] leading-tight text-muted-foreground">{parentName}</div>}
            <div className="truncate text-xs leading-tight">{b.name}</div>
          </div>
        </button>
      }
    />
    <TooltipContent><p>{`Load "${parentName ? `${parentName} — ${b.name}` : b.name}"`}</p></TooltipContent>
  </Tooltip>
)

// "Copy link" of a local bookmark: the address it stands for, on its mode's
// page (the link the Share dialog would give for that view).
const CopyLinkButton: React.FC<{ search: string }> = ({ search }) => {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    const link = modeShareUrl(bookmarkHref({ search }))
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      pushToast({ key: "clipboard", tone: "alert", title: "Could not copy to the clipboard", body: link, duration: 20000 })
    }
  }
  return <TooltipIconButton icon={copied ? Check : Link} tooltip="Copy its link" onClick={() => void copy()} className="h-8 w-8 shrink-0" />
}

// A local bookmark's own buttons. Day to day: add a child view (projects),
// open, copy the link. In edit mode: save to a remote provider, rename and
// delete.
const LocalRowActions: React.FC<{
  bookmark: Bookmark
  isProject: boolean
  /** The query the row opens (a project's: its first child's). */
  search: string
  editMode: boolean
  isSaving: boolean
  onOpen: () => void
  onSaveChild: (id: string) => void
  onStartEdit: (b: Bookmark) => void
  onDelete: (id: string) => void
}> = ({ bookmark: b, isProject, search, editMode, isSaving, onOpen, onSaveChild, onStartEdit, onDelete }) => (
  editMode ? (
    <>
      <SaveToRemoteButton bookmark={b} />
      <TooltipIconButton icon={Pencil} tooltip="Rename" onClick={() => onStartEdit(b)} className="h-8 w-8 shrink-0" />
      <TooltipIconButton icon={Trash2} tooltip={isProject ? "Delete (with its views)" : "Delete"} onClick={() => onDelete(b.id)} className="h-8 w-8 shrink-0" />
    </>
  ) : (
    <>
      {isProject && (
        <TooltipIconButton
          icon={Plus}
          tooltip="Save current view as a child of this project"
          onClick={() => onSaveChild(b.id)}
          disabled={isSaving}
          className="h-8 w-8 shrink-0"
        />
      )}
      <TooltipIconButton icon={ExternalLink} tooltip="Open this view" onClick={onOpen} className="h-8 w-8 shrink-0" />
      <CopyLinkButton search={search} />
    </>
  )
)

const BookmarkRow: React.FC<{
  bookmark: Bookmark
  isChild: boolean
  isActive: boolean
  editMode: boolean
  editId: string | null
  editName: string
  isSaving: boolean
  onRestore: (b: Bookmark) => void
  onStartEdit: (b: Bookmark) => void
  onEditNameChange: (name: string) => void
  onCommitRename: () => void
  onCancelEdit: () => void
  onSaveChild: (id: string) => void
  onDelete: (id: string) => void
  onDragStartItem: (id: string) => void
  onDropOnItem: (id: string) => void
  canDropOn: (id: string) => boolean
  // Set on the last child of an expanded project while a sibling PROJECT is
  // being dragged over that project's block — see the per-project wrapper's
  // own drag handlers below. Shows the same bottom-edge bar this row already
  // renders for its own (child-child) drag-over, just for a different reason.
  forceShowDropIndicator?: boolean
}> = ({
  bookmark: b, isChild, isActive, editMode, editId, editName, isSaving,
  onRestore, onStartEdit, onEditNameChange, onCommitRename, onCancelEdit, onSaveChild, onDelete,
  onDragStartItem, onDropOnItem, canDropOn, forceShowDropIndicator,
}) => {
  const [isDragOver, setIsDragOver] = useState(false)
  return (
    <ViewRow
      draggable
      onDragStart={() => onDragStartItem(b.id)}
      onDragOver={(e) => { if (!canDropOn(b.id)) return; e.preventDefault(); setIsDragOver(true) }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => { if (!canDropOn(b.id)) return; e.preventDefault(); setIsDragOver(false); onDropOnItem(b.id) }}
      className="cursor-grab active:cursor-grabbing"
      // Exact bookmark last restored, project or child.
      isActive={isActive}
      title={b.name}
      thumb={b.thumb}
      openProps={bookmarkClickProps(b, onRestore)}
      // Same width as BookmarkGroupHeader's collapse chevron button (+ the
      // row's own gap-1) so a child's thumbnail lines up directly under its
      // project's thumbnail instead of sitting further right or left of it.
      leading={isChild ? <span className="h-8 w-6 shrink-0" /> : undefined}
      titleSlot={editId === b.id ? <RenameField value={editName} onChange={onEditNameChange} onCommit={onCommitRename} onCancel={onCancelEdit} /> : undefined}
      actions={<LocalRowActions bookmark={b} isProject={!isChild} search={b.search} editMode={editMode} isSaving={isSaving} onOpen={() => onRestore(b)} onSaveChild={onSaveChild} onStartEdit={onStartEdit} onDelete={onDelete} />}
    >
      {/* Insertion indicator — a highlighted bar just below the hovered row,
          rather than outlining/circling the row itself (that read as "this
          row is selected", not "drop here"). Same visual regardless of
          whether the drop will reorder or reparent the dragged item. */}
      {(isDragOver || forceShowDropIndicator) && (
        <div className="pointer-events-none absolute inset-x-1 -bottom-0.5 h-0.5 rounded-full bg-primary" />
      )}
    </ViewRow>
  )
}

// A project (root) row rendered as a foldable group header — the collapse
// chevron, its geocoded name/view-count (still the click target to restore
// that viewport), and the add-child/rename/delete actions. `showThumbnail`
// (see the caller — tied to this group's own collapse state) shows the first
// child's thumbnail as a stand-in preview only while collapsed; once
// expanded, its children (BookmarkRow, isChild) already show their own
// thumbnails right below it, so the header's copy would be redundant.
const BookmarkGroupHeader: React.FC<{
  bookmark: Bookmark
  childCount: number
  thumb: string | null
  /** The query a click opens: the first child's, else the project's own. */
  openSearch: string
  showThumbnail: boolean
  isCollapsed: boolean
  onToggleCollapse: () => void
  isActive: boolean
  editMode: boolean
  editId: string | null
  editName: string
  isSaving: boolean
  onRestore: (b: Bookmark) => void
  onStartEdit: (b: Bookmark) => void
  onEditNameChange: (name: string) => void
  onCommitRename: () => void
  onCancelEdit: () => void
  onSaveChild: (id: string) => void
  onDelete: (id: string) => void
  onDragStartItem: (id: string) => void
  // Drop-target handling for reordering PROJECTS lives on the shared wrapper
  // around this header + its children (see the per-project block in the
  // main render loop) rather than here — hovering anywhere in an expanded
  // project's block should count as hovering that whole project, not just
  // its header, and a plain sibling <div> can't express that on its own.
  // showDropIndicator is that wrapper's own isDragOver, computed only for
  // the case where this header is the right place to show it (collapsed, or
  // no children at all — see the caller).
  showDropIndicator: boolean
}> = ({
  bookmark: b, childCount, thumb, openSearch, showThumbnail, isCollapsed, onToggleCollapse, isActive, editMode, editId, editName, isSaving,
  onRestore, onStartEdit, onEditNameChange, onCommitRename, onCancelEdit, onSaveChild, onDelete,
  onDragStartItem, showDropIndicator,
}) => (
  <ViewRow
    draggable
    onDragStart={() => onDragStartItem(b.id)}
    className="cursor-grab active:cursor-grabbing"
    isActive={isActive}
    title={b.name}
    titleClassName="font-medium"
    subtitle={`${childCount} view${childCount === 1 ? "" : "s"}`}
    thumb={thumb}
    showThumb={showThumbnail}
    openProps={bookmarkClickProps(b, onRestore)}
    leading={
      <Tooltip>
        {/* Span wrapper keeps the tooltip working when the button is disabled
            (no child views) — that's exactly when the "No child views yet"
            explanation matters. */}
        <TooltipTrigger
          delay={0}
          render={
            <span className="shrink-0">
              <button
                onClick={onToggleCollapse}
                disabled={childCount === 0}
                className="flex h-8 w-6 items-center justify-center text-muted-foreground disabled:opacity-30 cursor-pointer"
              >
                <ChevronDown className={cn("h-4 w-4 transition-transform", isCollapsed && "-rotate-90")} />
              </button>
            </span>
          }
        />
        <TooltipContent><p>{childCount === 0 ? "No child views yet" : isCollapsed ? "Expand" : "Collapse"}</p></TooltipContent>
      </Tooltip>
    }
    titleSlot={editId === b.id ? <RenameField value={editName} onChange={onEditNameChange} onCommit={onCommitRename} onCancel={onCancelEdit} /> : undefined}
    actions={<LocalRowActions bookmark={b} isProject search={openSearch} editMode={editMode} isSaving={isSaving} onOpen={() => onRestore(b)} onSaveChild={onSaveChild} onStartEdit={onStartEdit} onDelete={onDelete} />}
  >
    {showDropIndicator && <div className="pointer-events-none absolute inset-x-1 -bottom-0.5 h-0.5 rounded-full bg-primary" />}
  </ViewRow>
)

// Reorders (or reparents) bookmarks by dragging one onto another — `matches`
// picks out the sibling group both belong to (all roots, or all children of
// one particular parent); everything outside that group stays at its own
// array index untouched. Used both for a plain within-group reorder and,
// after reparenting a child (rewriting its parentId first), to also drop it
// at roughly the position it was dragged to rather than wherever the
// reparent left it.
function moveWithinGroup(list: Bookmark[], matches: (b: Bookmark) => boolean, fromId: string, toId: string): Bookmark[] {
  const indices: number[] = []
  list.forEach((item, i) => { if (matches(item)) indices.push(i) })
  const group = indices.map((i) => list[i])
  const fromPos = group.findIndex((b) => b.id === fromId)
  const toPos = group.findIndex((b) => b.id === toId)
  if (fromPos === -1 || toPos === -1 || fromPos === toPos) return list
  const reordered = [...group]
  const [moved] = reordered.splice(fromPos, 1)
  reordered.splice(toPos, 0, moved)
  const result = [...list]
  indices.forEach((idx, i) => { result[idx] = reordered[i] })
  return result
}

// Saved-view bookmarks — see lib/bookmarks.ts for the data model/restore
// mechanism. This is the sidebar (1-column tree) half of the feature;
// bookmarks-gallery-modal.tsx is the fullscreen (grid) half, modeled after
// RiverREM_UI's Runs list / GalleryModal.
//
// Two kinds, a "project" (root, no parentId — a viewport + full state) and a
// "view mode child" (parentId set, saved at that same project's viewport) —
// rendered as a project row with its children indented beneath it. Restoring
// a child while its parent project is already the active one leaves the
// camera alone (lib/bookmarks.ts's restoreBookmark) — whichever exact
// bookmark was last restored gets a solid border (+ a touch more padding).
export const BookmarksSection: React.FC<{
  state: AppState
  setState: SetAppState
  mapRef: React.RefObject<MapRef | null>
  isOpen: boolean
  onOpenChange: (open: boolean) => void
}> = ({ state, setState, mapRef, isOpen, onOpenChange }) => {
  const [bookmarks, setBookmarks] = useAtom(bookmarksAtom)
  const [activeProjectId, setActiveProjectId] = useAtom(activeBookmarkProjectIdAtom)
  const [activeBookmarkId, setActiveBookmarkId] = useAtom(activeBookmarkIdAtom)
  const [isSaving, setIsSaving] = useState(false)
  const [isGalleryOpen, setIsGalleryOpen] = useState(false)
  // ?bookmarksGallery=true - one-shot: open the gallery modal on arrival
  // (a moment after mount, so ?bookmarksUrl= bookmarks have landed).
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("bookmarksGallery") !== "true") return
    const t = setTimeout(() => setIsGalleryOpen(true), 800)
    return () => clearTimeout(t)
  }, [])
  const [editId, setEditId] = useState<string | null>(null)
  const [editName, setEditName] = useState("")
  // Gates the rename/delete buttons on every row — same "Edit layer names…"
  // convention as TerraDrawSystem.tsx's own layers editMode toggle, so
  // day-to-day use (restore a view, add a new one) isn't cluttered by them.
  const [editMode, setEditMode] = useState(false)
  const [folds, setFolds] = useAtom(bookmarksFoldsOpenAtom)
  const isFeaturedOpen = folds.featured, isOwnOpen = folds.own, isRemoteOpen = folds.remote ?? true
  const setIsFeaturedOpen = (v: boolean) => setFolds((f) => ({ ...f, featured: v }))
  const setIsOwnOpen = (v: boolean) => setFolds((f) => ({ ...f, own: v }))
  const setIsRemoteOpen = (v: boolean) => setFolds((f) => ({ ...f, remote: v }))
  // The saved views on Bluesky, Dropbox and Drive are a beta (Settings).
  const remoteBeta = useAtomValue(atprotoBetaEnabledAtom)
  // The Remote group's view count, reported by the (lazy) group once a list
  // is read; kept while the group is folded. Null: not known yet.
  const [remoteCount, setRemoteCount] = useState<number | null>(null)
  // A link that named the old Saved Views (?openSections=savedViews,
  // ?scrollTo=savedViews) lands on the Remote group: the section opens
  // (TerrainViewer.tsx, TerrainControlPanel.tsx), the group unfolds here.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const named = [...(params.get("openSections") ?? "").split(","), params.get("scrollTo") ?? ""].map((x) => x.trim())
    if (named.some((x) => REMOTE_BOOKMARKS_ALIASES.includes(x))) setFolds((f) => ({ ...f, remote: true }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const fileInputRef = useRef<HTMLInputElement>(null)

  // A remote view opens in place, as a Featured bookmark does: its query
  // applied through nuqs and the camera eased, no page reload.
  const handleApplyRemote = useCallback((search: string) => {
    track("tools-bookmarks", { action: "restore-remote" })
    applyViewSearch(search, setState, mapRef)
    setActiveBookmarkId(null)
    setActiveProjectId(null)
  }, [setState, mapRef, setActiveBookmarkId, setActiveProjectId])

  const handleRestorePreset = useCallback((preset: Bookmark) => {
    track("tools-bookmarks", { action: "restore-preset", preset: preset.name })
    restorePreset(preset, setState, mapRef)
    setActiveBookmarkId(null)
    setActiveProjectId(null)
  }, [setState, mapRef, setActiveBookmarkId, setActiveProjectId])

  // Which project (root) rows currently have their children folded away —
  // see collapsedBookmarkGroupsAtom's own comment.
  const [collapsedGroups, setCollapsedGroups] = useAtom(collapsedBookmarkGroupsAtom)
  const toggleGroupCollapse = useCallback((id: string) => {
    setCollapsedGroups((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }, [setCollapsedGroups])

  // List rows vs thumbnail grid — see bookmarksViewModeAtom / BookmarkGridTile.
  const [viewMode, setViewMode] = useAtom(bookmarksViewModeAtom)

  // Plain HTML5 drag-and-drop, no library: a project dropped on another
  // project reorders the roots; a child dropped on a sibling reorders within
  // its own parent. Deliberately NOT cross-project (a child dropped on a
  // different project's header/children, or a project dropped on any child
  // row) — canDropOn below is what a dragged row's onDragOver checks before
  // even calling preventDefault, so those combinations never light up the
  // drop indicator and the browser's own "not allowed" cursor shows instead;
  // see moveWithinGroup above for the actual reorder.
  const draggedIdRef = useRef<string | null>(null)
  const handleDragStartItem = useCallback((id: string) => { draggedIdRef.current = id }, [])
  // Which project is the current drop target while dragging another project
  // over it — tracked here (not as local state inside the header row) since
  // hovering ANY of that project's children while it's expanded should also
  // count, and those live in sibling DOM nodes the header can't see into.
  // The per-project wrapper below sets/clears this; BookmarkGroupHeader only
  // renders the indicator itself when there's nowhere else to put it
  // (collapsed, or no children), otherwise the LAST child renders it instead.
  const [dragOverProjectId, setDragOverProjectId] = useState<string | null>(null)
  const canDropOn = useCallback((targetId: string): boolean => {
    const draggedId = draggedIdRef.current
    if (!draggedId || draggedId === targetId) return false
    const dragged = bookmarks.find((b) => b.id === draggedId)
    const target = bookmarks.find((b) => b.id === targetId)
    if (!dragged || !target) return false
    // Dragging a project — only another project header is a valid target.
    if (!dragged.parentId) return !target.parentId
    // Dragging a child — only a sibling under the same project is valid.
    return target.parentId === dragged.parentId
  }, [bookmarks])
  const handleDropOnItem = useCallback((targetId: string) => {
    const draggedId = draggedIdRef.current
    draggedIdRef.current = null
    if (!draggedId || draggedId === targetId) return
    setBookmarks((prev) => {
      const dragged = prev.find((b) => b.id === draggedId)
      const target = prev.find((b) => b.id === targetId)
      if (!dragged || !target) return prev
      if (!dragged.parentId) {
        if (target.parentId) return prev // guarded by canDropOn already; kept defensive
        return moveWithinGroup(prev, (b) => !b.parentId, draggedId, targetId)
      }
      if (target.parentId !== dragged.parentId) return prev // guarded by canDropOn already; kept defensive
      return moveWithinGroup(prev, (b) => b.parentId === dragged.parentId, draggedId, targetId)
    })
  }, [setBookmarks])

  // Drag-to-resize the bookmark list's scroll area — same pointer-based
  // approach as theme-editor/ThemeEditorPanel.tsx's own resize handle, minus
  // the floating-panel positioning (this list sits in normal document flow,
  // so only its own height needs tracking, not screen position).
  const [listHeight, setListHeight] = useAtom(bookmarksListHeightAtom)
  const listRef = useRef<HTMLDivElement>(null)
  const resizeRef = useRef<{ startY: number; origH: number } | null>(null)
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const rz = resizeRef.current
      if (!rz) return
      setListHeight(Math.min(Math.max(96, rz.origH + (e.clientY - rz.startY)), Math.round(window.innerHeight * 0.8)))
    }
    const onUp = () => { resizeRef.current = null }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    return () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
    }
  }, [setListHeight])
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault()
    resizeRef.current = { startY: e.clientY, origH: listRef.current?.offsetHeight ?? 256 }
  }

  const roots = useMemo(() => {
    const ids = new Set(bookmarks.map((b) => b.id))
    // A child whose parent was since deleted floats up to root level instead
    // of silently vanishing from the list.
    return bookmarks.filter((b) => !b.parentId || !ids.has(b.parentId))
  }, [bookmarks])
  const childrenOf = useCallback(
    (id: string) => bookmarks.filter((b) => b.parentId === id),
    [bookmarks],
  )

  // Grid view flattens the tree the same way the gallery modal's "Flatten"
  // mode does: every project's children as tiles (labeled with the project's
  // name), a childless project (or orphan) as a tile of its own — so the
  // grid never wastes cells on organizational-only parent rows.
  const gridItems = useMemo(
    () => roots.flatMap((root) => {
      const children = childrenOf(root.id)
      return children.length > 0
        ? children.map((c) => ({ bookmark: c, parentName: root.name }))
        : [{ bookmark: root, parentName: undefined as string | undefined }]
    }),
    [roots, childrenOf],
  )

  // "Fold all" toggles based on whether every group with at least one child
  // is currently collapsed — so it always reads as a clean expand/collapse
  // pair instead of getting stuck once some groups are collapsed and others
  // aren't.
  const foldableRootIds = useMemo(() => roots.filter((r) => childrenOf(r.id).length > 0).map((r) => r.id), [roots, childrenOf])
  const allGroupsCollapsed = foldableRootIds.length > 0 && foldableRootIds.every((id) => collapsedGroups.includes(id))
  const handleToggleFoldAll = useCallback(() => {
    setCollapsedGroups(allGroupsCollapsed ? [] : foldableRootIds)
  }, [allGroupsCollapsed, foldableRootIds, setCollapsedGroups])

  const saveBookmark = useCallback(async (parentId?: string) => {
    setIsSaving(true)
    track("tools-bookmarks", { action: "save", child: !!parentId })
    try {
      const thumb = await captureBookmarkThumbnail(mapRef)
      // Full nuqs state lives entirely in the query string already (every
      // viewport/viz-mode/option param) — this is the same string a shared
      // link would carry, just snapshotted for later instead of copied now.
      // appMode is written even at its default: the default differs per
      // host (historical-satellite.iconem.com opens in historical mode), so
      // a terrain bookmark saved on one host must not open in historical
      // mode on the other.
      const searchParams = new URLSearchParams(window.location.search)
      if (!searchParams.has("appMode")) searchParams.set("appMode", String(state.appMode ?? "terrain"))
      const search = searchParams.toString()
      const ts = Date.now()
      // crypto.randomUUID() throws on a non-secure context (plain HTTP, not
      // localhost) — this 'uuid' package version works everywhere, same
      // reasoning as TerraDrawSystem.tsx's own use of it.
      const makeId = () => uuidv4()

      if (parentId) {
        // Explicit child save (e.g. a project row's own "+" button) — a
        // shorthand of whichever viz modes are actually on, since that's
        // what distinguishes it from its siblings, not the (shared) viewport.
        const bookmark: Bookmark = { id: makeId(), name: summarizeActiveVizModes(state), ts, thumb, search, parentId }
        setBookmarks((prev) => [bookmark, ...prev])
        setActiveProjectId(parentId)
        setActiveBookmarkId(bookmark.id)
        return
      }

      // New project (root): reverse-geocode the viewport center into
      // "Country - Region/City" (falls back to a timestamp if the lookup
      // fails/times out). Immediately paired with one child capturing the
      // current viz-mode snapshot — a bare project row with no children
      // used to look like an empty shell until the user thought to add one
      // manually; every "Save View" now leaves a project with at least its
      // own state already represented as a child.
      const projectName = (await reverseGeocodeLabel(state.lat, state.lng)) ?? new Date().toLocaleString()
      const project: Bookmark = { id: makeId(), name: projectName, ts, thumb, search }
      const child: Bookmark = { id: makeId(), name: summarizeActiveVizModes(state), ts, thumb, search, parentId: project.id }
      setBookmarks((prev) => [project, child, ...prev])
      setActiveProjectId(project.id)
      setActiveBookmarkId(child.id)
    } finally {
      setIsSaving(false)
    }
  }, [mapRef, state, setBookmarks, setActiveProjectId, setActiveBookmarkId])

  // The current view, for the Remote group's "save the current view": the
  // same query string and picture Save View keeps, the place as its title.
  const getCurrentView = useCallback(async () => {
    const thumb = await captureBookmarkThumbnail(mapRef)
    const searchParams = new URLSearchParams(window.location.search)
    if (!searchParams.has("appMode")) searchParams.set("appMode", String(state.appMode ?? "terrain"))
    const place = await reverseGeocodeLabel(state.lat, state.lng)
    const title = [place, summarizeActiveVizModes(state)].filter(Boolean).join(" — ")
    return { title, search: searchParams.toString(), thumb }
  }, [mapRef, state])

  // Deleting a project (parent) also deletes its view-mode children — only
  // an orphan whose parent bookmark is missing entirely (e.g. a partial
  // import) floats up to root instead of vanishing (see `roots` above).
  const handleDelete = useCallback((id: string) => {
    setBookmarks((prev) => prev.filter((b) => b.id !== id && b.parentId !== id))
  }, [setBookmarks])

  const handleRename = useCallback((id: string, name: string) => {
    setBookmarks((prev) => prev.map((b) => (b.id === id ? { ...b, name } : b)))
  }, [setBookmarks])

  const commitRename = useCallback(() => {
    if (editId) handleRename(editId, editName)
    setEditId(null)
  }, [editId, editName, handleRename])

  const handleRestore = useCallback((b: Bookmark) => {
    // Clicking a project restores whatever its current first child (by
    // display order — the same one the header's own thumbnail shows, so
    // dragging a different child to the front changes both together)
    // represents, rather than the project's own frozen search snapshot —
    // that first child IS "the project's view" as far as the list shows it.
    // Falls back to the project itself if it has no children.
    const target = !b.parentId ? (childrenOf(b.id)[0] ?? b) : b
    track("tools-bookmarks", { action: "restore" })
    restoreBookmark(target, setState, activeProjectId, setActiveProjectId, setActiveBookmarkId, mapRef)
  }, [setState, activeProjectId, setActiveProjectId, setActiveBookmarkId, mapRef, childrenOf])

  const handleExport = useCallback(() => {
    track("tools-bookmarks", { action: "export", count: bookmarks.length })
    const blob = new Blob([exportBookmarksJson(bookmarks)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `terrain-viewer-bookmarks-${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
  }, [bookmarks])

  const handleImportFile = useCallback((file: File) => {
    file.text().then((text) => {
      try {
        const imported = JSON.parse(text)
        if (!Array.isArray(imported)) return
        track("tools-bookmarks", { action: "import", count: imported.length })
        setBookmarks((prev) => mergeImportedBookmarks(prev, imported as Bookmark[]))
      } catch (e) {
        console.error("Failed to import bookmarks:", e)
      }
    })
  }, [setBookmarks])

  return (
    <>
    <Section
      title="Bookmarks"
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      // Gallery on the header, so it is reachable without expanding the
      // section first - it is a view OF the bookmarks, not one of the
      // actions inside the list.
      headerExtra={
        <TooltipIconButton
          // Images (a stack of pictures), not GalleryThumbnails (a frame with
          // a filmstrip beneath it) - that one reads as a carousel control,
          // which is not what this opens.
          icon={Images}
          tooltip="Gallery - every saved view, fullscreen"
          onClick={() => setIsGalleryOpen(true)}
          // The Featured bookmarks are in the gallery too, so it opens even
          // before the visitor has saved a view of their own.
          disabled={bookmarks.length === 0 && PRESET_BOOKMARKS.length === 0}
        />
      }
    >
      <div className="space-y-2">
        {/* One non-wrapping toolbar row. Only the Save View button is
            flexible (flex-1 min-w-0 — its label truncates before anything
            overflows); every icon-sized control is shrink-0, so at narrow
            sidebar widths the text button absorbs all the squeeze. */}
        <div className="flex min-w-0 items-center gap-2">
          <TooltipButton
            icon={BookmarkIcon}
            label={isSaving ? "Saving…" : "Save View"}
            tooltip="Save the current viewport and every visualization setting as a new project bookmark"
            onClick={() => saveBookmark()}
            disabled={isSaving}
            className="flex-1 min-w-0"
          />
          {/* List/grid presentation toggle — same icon-button-group pattern
              as RiverREM_UI's runsView selector (List/LayoutGrid pair in one
              bordered group, active segment inverted). h-9 matches the
              size="icon" buttons sharing this row. */}
          <div className="inline-flex h-9 shrink-0 overflow-hidden rounded-md border">
            {([
              ["list", List, "List view — projects with their views indented beneath"],
              ["grid", LayoutGrid, "Grid view — every saved view as a thumbnail tile"],
            ] as const).map(([v, Icon, tip]) => (
              <Tooltip key={v}>
                <TooltipTrigger
                  delay={0}
                  render={
                    <button
                      onClick={() => setViewMode(v)}
                      aria-label={tip}
                      className={cn(
                        "px-2 cursor-pointer transition-colors",
                        viewMode === v ? "bg-foreground text-background" : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </button>
                  }
                />
                <TooltipContent><p>{tip}</p></TooltipContent>
              </Tooltip>
            ))}
          </div>
          <TooltipIconButton
            icon={allGroupsCollapsed ? ChevronsUpDown : ChevronsDownUp}
            tooltip={allGroupsCollapsed ? "Expand all projects" : "Fold all projects"}
            onClick={handleToggleFoldAll}
            variant="outline"
            disabled={foldableRootIds.length === 0 || viewMode === "grid"}
            className="shrink-0"
          />
          <Tooltip>
            <TooltipTrigger
              delay={0}
              render={
                <span className="shrink-0">
                  <Toggle
                    pressed={editMode}
                    onPressedChange={setEditMode}
                    variant="outline"
                    aria-label={editMode ? "Done editing bookmarks" : "Rename or delete bookmarks, local and remote"}
                    className="cursor-pointer"
                  >
                    <Edit className="h-4 w-4" />
                  </Toggle>
                </span>
              }
            />
            <TooltipContent><p>{editMode ? "Done editing" : "Rename or delete bookmarks, local and remote"}</p></TooltipContent>
          </Tooltip>
        </div>

        <Collapsible open={isFeaturedOpen} onOpenChange={setIsFeaturedOpen}>
          <div className="flex items-center justify-between gap-2">
            <CollapsibleTrigger className="flex-1 min-w-0 text-left cursor-pointer">
              {/* Outline star (lucide's default stroke-only render) — a
                  filled one would read as "already favorited". */}
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground uppercase tracking-wide"><Star className="h-3 w-3 shrink-0" />Featured <span className="normal-case tracking-normal">({PRESET_BOOKMARKS.length})</span></span>
            </CollapsibleTrigger>
            <CollapsibleTrigger className="cursor-pointer">
              <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", isFeaturedOpen && "rotate-180")} />
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className="space-y-0.5 pt-1">
            {PRESET_BOOKMARKS.map((preset) => (
              <PresetBookmarkRow key={preset.id} preset={preset} onRestore={handleRestorePreset} />
            ))}
          </CollapsibleContent>
        </Collapsible>

        {(
          <Collapsible open={isOwnOpen} onOpenChange={setIsOwnOpen}>
            {/* Same header as Featured above, and foldable the same way.
                Local: the bookmarks of this browser (localStorage). */}
            <div className="flex items-center justify-between gap-2 pb-1 pt-0.5">
              <CollapsibleTrigger className="flex-1 min-w-0 text-left cursor-pointer">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground uppercase tracking-wide"><HardDrive className="h-3 w-3 shrink-0" />Local <span className="normal-case tracking-normal">({roots.length})</span></span>
              </CollapsibleTrigger>
              <CollapsibleTrigger className="cursor-pointer">
                <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", isOwnOpen && "rotate-180")} />
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent>
            {roots.length === 0 ? (
              <p className="px-1 py-3 text-xs text-muted-foreground text-center">Click Save View above to save your first bookmark!</p>
            ) : (<>
            <div
              ref={listRef}
              className="space-y-1 overflow-y-auto"
              style={{ height: listHeight ?? 256 }}
            >
              {viewMode === "grid" ? (
                <div className="grid grid-cols-2 gap-2">
                  {gridItems.map(({ bookmark: b, parentName }) => (
                    <BookmarkGridTile
                      key={b.id}
                      bookmark={b}
                      parentName={parentName}
                      isActive={activeBookmarkId === b.id}
                      onRestore={handleRestore}
                    />
                  ))}
                </div>
              ) : roots.map((project) => {
                const children = childrenOf(project.id)
                const isCollapsed = collapsedGroups.includes(project.id)
                const isDragOverProject = dragOverProjectId === project.id
                return (
                  <div
                    key={project.id}
                    className="space-y-1"
                    // Reordering PROJECTS is scoped to this whole block (header
                    // + every visible child), not just the header row — a
                    // child's own onDragOver already rejects a dragged project
                    // (canDropOn) and returns without stopping propagation, so
                    // it bubbles up to here; this is what actually decides
                    // "hovering anywhere in project X's expanded group counts
                    // as hovering project X".
                    onDragOver={(e) => { if (!canDropOn(project.id)) return; e.preventDefault(); setDragOverProjectId(project.id) }}
                    onDragLeave={() => setDragOverProjectId((prev) => (prev === project.id ? null : prev))}
                    onDrop={(e) => {
                      if (!canDropOn(project.id)) return
                      e.preventDefault()
                      setDragOverProjectId(null)
                      handleDropOnItem(project.id)
                    }}
                  >
                    <BookmarkGroupHeader
                      bookmark={project}
                      childCount={children.length}
                      thumb={children[0]?.thumb ?? null}
                      openSearch={children[0]?.search ?? project.search}
                      showThumbnail={isCollapsed}
                      isCollapsed={isCollapsed}
                      onToggleCollapse={() => toggleGroupCollapse(project.id)}
                      isActive={activeBookmarkId === project.id}
                      editMode={editMode}
                      editId={editId}
                      editName={editName}
                      isSaving={isSaving}
                      onRestore={handleRestore}
                      onStartEdit={(bm) => { setEditId(bm.id); setEditName(bm.name) }}
                      onEditNameChange={setEditName}
                      onCommitRename={commitRename}
                      onCancelEdit={() => setEditId(null)}
                      onSaveChild={saveBookmark}
                      onDelete={handleDelete}
                      onDragStartItem={handleDragStartItem}
                      // Nothing to show below the header when it's collapsed
                      // or has no children — otherwise the last child (below)
                      // renders it instead, at the bottom of the open group.
                      showDropIndicator={isDragOverProject && (isCollapsed || children.length === 0)}
                    />
                    {!isCollapsed && children.map((child, childIndex) => (
                      <BookmarkRow
                        key={child.id}
                        bookmark={child}
                        isChild
                        isActive={activeBookmarkId === child.id}
                        editMode={editMode}
                        editId={editId}
                        editName={editName}
                        isSaving={isSaving}
                        onRestore={handleRestore}
                        onStartEdit={(bm) => { setEditId(bm.id); setEditName(bm.name) }}
                        onEditNameChange={setEditName}
                        onCommitRename={commitRename}
                        onCancelEdit={() => setEditId(null)}
                        onSaveChild={saveBookmark}
                        onDelete={handleDelete}
                        onDragStartItem={handleDragStartItem}
                        onDropOnItem={handleDropOnItem}
                        canDropOn={canDropOn}
                        forceShowDropIndicator={isDragOverProject && childIndex === children.length - 1}
                      />
                    ))}
                  </div>
                )
              })}
            </div>
            {/* render={<div/>} merges the tooltip's hover handlers onto the
                handle itself — onPointerDown (startResize) stays untouched. */}
            <Tooltip>
              <TooltipTrigger
                render={
                  <div
                    className="mx-auto mt-1 h-2 w-10 cursor-ns-resize touch-none rounded-full bg-border hover:bg-muted-foreground/50"
                    onPointerDown={startResize}
                  />
                }
              />
              <TooltipContent><p>Drag to resize</p></TooltipContent>
            </Tooltip>
            </>
            )}
            <div className="flex gap-2 pt-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ""
                  if (f) handleImportFile(f)
                }}
              />
              <Button variant="outline" size="sm" className="flex-1 cursor-pointer" onClick={() => fileInputRef.current?.click()}>
                <Upload className="h-3.5 w-3.5 mr-1" /> Import
              </Button>
              <Button variant="outline" size="sm" className="flex-1 cursor-pointer" disabled={bookmarks.length === 0} onClick={handleExport}>
                <DownloadIcon className="h-3.5 w-3.5 mr-1" /> Export
              </Button>
            </div>
            </CollapsibleContent>
          </Collapsible>
        )}

        {remoteBeta && (
          <Collapsible open={isRemoteOpen} onOpenChange={setIsRemoteOpen}>
            {/* Remote: the views saved on Bluesky, Dropbox or Drive, behind
                a link anyone opens (remote-bookmarks.tsx, loaded when shown). */}
            <div id="bookmarks-remote" className="flex items-center justify-between gap-2 pb-1 pt-0.5">
              <CollapsibleTrigger className="flex-1 min-w-0 text-left cursor-pointer">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground uppercase tracking-wide"><Cloud className="h-3 w-3 shrink-0" />Remote <span className="normal-case tracking-normal">({remoteCount === null ? "shareable" : `${remoteCount} shareable`})</span></span>
              </CollapsibleTrigger>
              <CollapsibleTrigger className="cursor-pointer">
                <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", isRemoteOpen && "rotate-180")} />
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent>
              {isRemoteOpen && (
                <Suspense fallback={<Loader2 className="mx-auto my-2 h-4 w-4 animate-spin text-muted-foreground" />}>
                  <RemoteBookmarksGroup getCurrentView={getCurrentView} editMode={editMode} onApply={handleApplyRemote} onCount={setRemoteCount} />
                </Suspense>
              )}
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>

    </Section>
    {/* Outside the Section on purpose: the Section's children are its
        collapsible content, and the header's Gallery button has to work
        while the section is folded. Inside, the modal was simply not
        mounted whenever the list was closed. */}
    <BookmarksGalleryModal
      open={isGalleryOpen}
      onClose={() => setIsGalleryOpen(false)}
      bookmarks={bookmarks}
      setState={setState}
      mapRef={mapRef}
      onDelete={handleDelete}
      onRename={handleRename}
      onApplyRemote={handleApplyRemote}
    />
    </>
  )
}
