### The NOAA multibeam audit of 2026, and our own test

[This audit](https://github.com/rpinho/noaa-seabed-wreck-audit-2026) ([Zenodo record](https://zenodo.org/records/25260357)) searched open American seabed grids for wrecks by shape alone. It came out on 2026-12-15. The method is worth reusing. Its headline claims need care.

**What it is.** Ricardo Pinho, with AI agents doing much of the work (the report says so), ran one detector over 38 NOAA grids: 19 surveys, 2,732 km², cells of 0.5 to 8 m. The code is MIT, the data and figures CC BY 4.0. The repository says nothing about the author's background. Its "independent referee" report is unsigned and names no outside reviewer. It is not a journal's peer review.

**What it says it found**

| Claim | What is published | Our reading |
|---|---|---|
| Two unidentified wrecks "confirmed by the agency", off Key West and in the Straits of Mackinac | The names of two officials and a date. No letter, no link | Plausible, not verifiable. "Unidentified" means the ship has no name, not that nobody knew the site. The Mackinac one carries a Michigan site number, and the report does not say when it was given |
| A third shape in the Gulf of Maine | Reported to the agency, no answer yet | Open. The report says it could be a boulder |
| 8 charted wrecks 188 to 662 m off | A table of distances to the nearest chart symbol | True as a distance, weak as an error. See below |
| 6 wrecks missing from the chart | Distances of 2.9 to 7.8 km to the nearest symbol | Not checked |

**Why the offsets say little.** Five of the eight wrecks are in the Straits of Mackinac and Whitefish Bay. There, NOAA's service holds wreck symbols only in its "general" charts, none at a larger scale (checked on 2026-12-17). NOAA [states the scale](https://encdirect.noaa.gov/arcgis/rest/services/encdirect/enc_general/MapServer) of these: 1:600,001 to 1:1,500,000. One millimetre on such a chart is 600 m or more. For six of the eight, the audit's own table shows a published position within 3 to 60 m of the hull. So the wrecks were well located, and only the small-scale symbol is coarse. For the other two, the nearest symbol could belong to another wreck.

**What is withheld.** The positions of the three unidentified shapes, rightly. Also missing, and more of a problem: how many shapes the detector raised in all, and how many were thrown out by hand. Without that, its rate of false alarms is unknown. The script that fetched and scanned the grids is not included either. The six automatic tests pass, but they check the tables and the hidden positions, not the search itself.

**How it works, beside ours**

| Step | The audit | `hull()` in the INFOMAR script |
|---|---|---|
| Seabed removed | Gaussian blur, 28 m, then a plane fitted on a ring 16 to 48 m out | Median over 1.6 times the known length, or 96 m |
| What counts as raised | 0.75 m, then 1.5 m above the ring | 0.5 m, 4 times the noise, or a fifth of the highest point near the known position |
| Which patch | Every patch that passes the limits | The largest one near the known position |
| Limits | Length 15 to 160 m, length over width 1.9 to 9, edge slope 12° or more, flat surroundings | Length and distance against the inventory |
| Length | Principal axes | Principal axes |

Two of its ideas are worth taking: the limits on shape, and sonar backscatter as a second witness, because a steel hull echoes louder than sand. The limit on rough ground (0.35 m) is too strict as published. By the report's own figures (height divided by its signal-to-noise value), three of its fourteen named wrecks exceed it, and the Key West one sits right on it.

**Our test.** The 452 [INFOMAR cut-outs](/dev/dataset-indexes#infomar-cut-outs-around-the-wrecks) are 600 m squares around known wrecks. `hull()` finds a hull on 322 of them when it knows the position. We hid the position and the length, and looked again. Both methods were counted on the same squares, 155 km² in all.

| Without the known position | Right hull ranked first | Right hull found at all | Other patches per km² |
|---|---|---|---|
| Our patches, no limits | 271 of 322 (84 %) | 98 % | 5.9 |
| Our patches, with the audit's size and shape limits | 173 (54 %) | 55 % | 0.5 |
| The audit's detector as published | 181 (56 %) | 57 % | 0.3 |

A patch picked at random would be right about 1 time in 100.

What this means:

- **The position helps less than expected.** On a small square, the biggest bump is the wreck 84 % of the time.
- **Length decides.** The audit's detector finds 82 % of hulls over 80 m, 55 % of those from 40 to 80 m, and 26 % of shorter ones.
- **The limits cost as much as they give.** They remove nine false patches in ten, and almost half the wrecks.
- **Even 0.3 per km² is a lot.** On an area like the audit's 2,732 km², that rate would give more than 700 patches to check by eye.

Limits of the test:

- The 322 hulls were picked by the same kind of method, so the 98 % is close to certain by design. Counted on all 452 wrecks, the first patch is the right hull in 60 % of cases, and in 38 % with the limits.
- The audit's detector wants square cells, so some grids were resampled for it.
- The squares sit around wrecks, so they are not a fair sample of the sea floor.
- The "other patches" were only counted, not looked at. Some may be wreckage.

The script is `docs/scripts/test-hull-blind.py`. It takes one minute and prints totals only.

**On NOAA's open grids.** This is the next step if we want one, and it was not run. The [inventory](https://github.com/rpinho/noaa-seabed-wreck-audit-2026/blob/main/data/survey_inventory.json) names the 38 files. It would take a small loop to cut each grid into overlapping squares, and charted wrecks from the larger-scale charts as the truth. Count the false alarms first. Keep any unlisted shape private and send it to the agency.

**Worth it?** Yes for the limits, the backscatter check and the habit of reporting first. No as proof that a script finds lost ships on its own: each find still needed an archaeologist.
