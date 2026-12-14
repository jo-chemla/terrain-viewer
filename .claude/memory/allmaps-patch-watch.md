---
name: allmaps-patch-watch
description: Our pnpm patch on @allmaps/maplibre (padded camera) is fixed upstream by PR 914; drop it on the first release that has it
type: project
---

`patches/@allmaps__maplibre@1.0.0-beta.44.patch` makes `WarpedMapLayer.render()` take the canvas centre instead of `map.getCenter()` (the padded centre, so every warped map was offset with the sidebar padding). Upstream fix: allmaps/allmaps PR 914, merged into `develop` on 2026-12-14. npm `latest` was still 1.0.0-beta.44 that day.

**Why:** carrying a patch on a dist file breaks silently on any version bump.
**How to apply:** when bumping `@allmaps/maplibre`, check `npm view @allmaps/maplibre versions` for a release after 2026-12-14 that contains PR 914 (grep `unproject([viewportSize[0] / 2` in its dist); then remove the patch file and its `patchedDependencies` entry in `pnpm-workspace.yaml`, and move the Watch row on the upstream requests page to Merged. See [[watch-roof-shapes-mlt-meshes]].
