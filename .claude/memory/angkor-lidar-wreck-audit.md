---
name: angkor-lidar-wreck-audit
description: Angkor and Southeast Asia lidar (EFEO, Archaeoscape, DEEPFOREST) is closed, nothing to add; NOAA wreck audit 2026 judged, and hull() measured blind on the 452 INFOMAR cut-outs
metadata:
  type: project
---

Research of 2026-12-17. Full text in `docs/content/docs/dev/hostable-datasets.mdx`.

**Angkor**
- Archaeoscape (888 km2, 0.5 m) is on request on Zenodo, with positions and absolute heights removed. Its licence forbids sharing and locating: never propose it as a source, not even "load your own".
- KALC, CALI, CHAMPA (Laos), Sukhothai, Penanggungan: no public file or address. DEEPFOREST is an ANR project (ANR-25-CE56-6071, October 2025, 48 months), not ERC; no data.
- EFEO's old web viewer is online but its tile store is gone; the current one needs a login. Asia Air Survey has a public red relief picture of Angkor Thom: link only.
- Best open terrain: Copernicus GLO-30, already in the library (`custom-global-cop30`) and what Mapterhorn serves there. It shows the barays and moats with a 12 to 45 m colour range; GEDTM30 is worse under the trees.

**Wreck audit (rpinho, Zenodo 25260357)**
- The agency confirmations are names and a date, no document. The 188 to 662 m offsets mostly measure NOAA's "general" charts (1:600,001 to 1:1,500,000), so they are not survey errors.
- `docs/scripts/test-hull-blind.py`: without the known position the top patch is the right hull on 271 of 322 squares (84 %), 5.9 other patches per km2; with shape limits 54 % and 0.5; the audit's own detector 56 % and 0.3.
- Use at most 4 worker processes on these median filters: 20 ran out of memory.

**How to apply:** do not search again for open Angkor lidar unless EFEO announces a release. Wreck positions (owner, 2026-12-25): the old rule "never write positions of unlisted wrecks" is lifted for our own finds, which may be published with their position as unverified candidates and are still reported to the agency in charge; a position someone else keeps private (the audit's three unidentified shapes) is not searched for. No candidate of our own existed on that date: the blind test only counted the other patches. Archaeoscape stays closed whatever the rule. See [[hostable-datasets]], [[infomar-fine-grids]].
