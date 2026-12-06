---
name: meta-tracker-issue
description: The user's "tracker" / "mega GitHub tracker" is issue #5 of Iconem/terrain-viewer (Epic Tracker ToDos); how entries are added
type: reference
---

When the user says "the tracker", "the mega GitHub tracker" or "the meta issue", they mean
https://github.com/Iconem/terrain-viewer/issues/5 ("Epic Tracker ToDos - Terrain-Viewer").
The user confirmed it on 2026-12-06. Items such as COG export, 3D Tiles/COPC layers,
the Ctrl+K command bar live there; data source ideas are in the sibling epic #29.

Entries are checkboxes in the issue body, grouped under `## Quick Fixes`, `## Todo Next`,
`## Medium`, `## Ideas / To be discussed`, `## Maplibre features…`, `## Todo long-term`,
`## Instructions`. Add by editing the body (`gh issue view 5 --json body`, edit, `gh issue edit 5 --body-file`),
next to related items, and mark agent comments inside an item with "LLM note:". Read the
current body first; never work from an old copy.

Related: [[lidar-lens-reference]].
