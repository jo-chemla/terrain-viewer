---
name: large-geoglyphs-page
description: Large figure geoglyphs docs page (2026-12-07) - 20 figures, which show in terrain (3 US mounds) and why; OSM via QLever for positions; googlesat over Nazca; render recipe
metadata:
  type: project
---

`docs/content/docs/features/large-geoglyphs.mdx`, sibling of [[amazon-geoglyphs-page]] (linked from it and from features/meta.json). 20 figures, same 2x1 split recipe (hillshade A on Mapterhorn, imagery B, `hillshadeMethod=standard`). Thumbnails `docs/public/screenshots/large-geoglyphs/` (media release), 1600x800 headless renders, 60 s wait, fresh browser per shot, 4 in parallel, against prod (see [[rem-headless-renders]]).

**Result: 3 in terrain, 17 imagery only.** Serpent Mound and the Great Bear Mound (Effigy Mounds NM) are sharp in 3DEP 1 m (the bear is hidden by trees in the imagery); Rock Eagle shows as a mound without wings. England's hill figures (Uffington, Cerne Abbas, Long Man, Westbury, Kilburn) do not show in the EA 1 m lidar, though the hillforts beside them do (the Trendle, Bratton Camp). Nazca/Palpa/Paracas/Atacama/Pintados/Ushtogay: 30 m GLO-30, nothing; GEM-15 DSM at Ushtogay is speckle. Blythe Intaglios: not in 3DEP 1 m. Marree Man: not in Mapterhorn (AUS 5 m where it exists).

**Positions:** Wikipedia/Wikidata APIs were rate-limited (429, "search too busy") on 2026-12-07; OpenStreetMap through QLever (`https://qlever.dev/api/osm-planet`, `osmkey:historic` + `osmkey:name`, geometry centre) had every named Nazca figure (Colibrí way/506261221, Mono, Araña, Condor, Gigante...) and most others. OSM around Nazca also holds many user-invented "figures"; only well-known ones were used. Overpass-api.de answered 406 to curl.

**Imagery:** Esri World Imagery over Nazca and Cerro Unitas is too soft to see the figures; `basemapSourceB=googlesat` (Google Satellite, no labels) is sharp. `google` is Hybrid and puts POI labels on the figures (some wrong: "Urubu/Colibri" on the condor).

Not done: an Esri-vs-Google comparison card, Sajama Lines and Topock Maze (listed as left out).
