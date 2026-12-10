---
name: timeline-outlines-item-counts
description: Timeline item outlines on the map, Sources Coverage item counts, overlay pills on any basemap, the multi-source combobox (2026-12-10); what is unverified in a real browser
type: project
---

# Timeline outlines, item counts, overlay pills (2026-12-10)

- **Outlines of the items in the timeline's window**: the panel publishes
  `timelineItemOutlinesAtom` (lib/timeline-item-outlines.ts, one rectangle per
  catalog tick with a ref and bounds in `visibleItems`, republished only when
  the refs change) and `timelineHoveredItemAtom` (a tick's pointerenter/leave).
  `TimelineItemOutlinesLayer` draws one GeoJSON source with three line layers;
  the hover is a `filter` on the ref, never a data rebuild. Switch:
  `timelineItemOutlinesOnAtom` (storage "timelineItemOutlines", default on),
  NOT gated on the coverage master switch.
- **Overlay pills on any basemap**: `overlaySidesByRef` was built from
  `showingViews` (views whose basemap is a timeline source), so a catalog item
  used as overlay over Google Hybrid / any static basemap had no pill; Bing and
  Wayback are timeline sources, which is why the pills appeared with them. It
  now iterates `activeViews`; `step()` takes `activeSide` when the selected
  overlay pill belongs to it (resolveSide skips non-historical views).
- **Item counts**: every Sources Coverage group/section header shows on its
  right `aggregateItems` (lib/catalog-progress.ts): "87" once loaded, "17/87(+)"
  while loading, nothing with no row on. Footprint leaves count their features
  via `coverageCountsAtom` (written by the primary view's CoverageOverlayLayer).
  The former on/N source counts and the count beside the spinner are gone.
- **Coverage list sources**: `CoverageFilter.groups: string[]` (empty = all);
  the old single `group` is still read by `selectedCoverageGroups`.
  `components/ui/combobox.tsx` is shadcn's base-vega combobox adapted (no
  input-group in this project: select-like trigger, search input in the popup).

Unverified in a real browser (agent preview has no rAF): the outlines and the
hover, pills over a static basemap, the combobox keeping the popup open on a pick.
