## Angkor and Southeast Asia

**Nothing to add to the library.** None of the lidar over Angkor, Laos, Thailand or Indonesia is open, and no public address serves it. The best open elevation there is Copernicus GLO-30, at 30 m, which the app already has. Checked on 2026-12-17.

One laboratory holds almost all of it: [archaeoscape.ai](https://archaeoscape.ai/) at the École française d'Extrême-Orient (EFEO), founded by Damian Evans, who [died in September 2023](https://www.efeo.fr/uploads/2026/01/rapport-annuel-efeo-2024.pdf). Christophe Pottier took over. The [European Commission's project page](https://cordis.europa.eu/project/id/866454/reporting) counts more than 7,500 km² in Cambodia, Laos, Thailand and Indonesia.

| Dataset | What it holds | Status | Licence | In the app |
|---|---|---|---|---|
| [Archaeoscape](https://archaeoscape.ai/data/2024/) | 888 km² of Cambodia at 0.5 m: photos, ground height, 31,141 outlined features | On request, on [Zenodo](https://zenodo.org/records/14409524) | [EFEO's own](https://archaeoscape.ai/data/2024/): research only, no sharing, no locating | No |
| KALC 2012 and [CALI 2015](https://cordis.europa.eu/project/id/639828/reporting) | The full Cambodian surveys. CALI alone is over 2,000 km² | Not public. No download found | None published | No |
| [CHAMPA](https://www.efeo.fr/uploads/2026/01/rapport-annuel-efeo-2024.pdf) | About 4,000 km² round Champasak and Savannakhet, Laos | Not public | None published | No |
| [Sukhothai and Mount Penanggungan 2024](https://www.efeo.fr/uploads/2026/01/rapport-annuel-efeo-2024.pdf) | 656 km² in Thailand, 229 km² in East Java | Not public | None published | No |
| [DEEPFOREST](https://anr.fr/Project-ANR-25-CE56-6071) | A research project that uses the surveys above | Runs to 2029. No data released | None published | No |
| [Angkor Thom relief map](https://www.arcgis.com/home/item.html?id=345f0ac68a104899b725b0bc739050f9) (Asia Air Survey) | A coloured picture made from lidar, about 1 m per pixel. No heights | Public web map | Terms allow a link with the source named. They grant no reuse | Link only |
| [Copernicus GLO-30](https://portal.opentopography.org/raster?opentopoID=OTSDEM.032021.4326.3) | Surface heights, 30 m, whole world | Open, streams | [Free use with the notice](https://docs.sentinel-hub.com/api/latest/static/files/data/dem/resources/license/License-COPDEM-30.pdf) | Already there |

### Archaeoscape

This is the one part of the Angkor lidar that people outside the team can get. The [paper](https://arxiv.org/abs/2412.05203) (NeurIPS 2024) calls it "open credentialized access". In practice a person sends their name, employer, supervisor and a promise, and EFEO decides.

It cannot go on a map, for two reasons:

- **The positions were removed on purpose.** The files are GeoTIFFs, but the paper says they are "stripped of georeferencing and absolute elevation information", to protect remote sites from looting.
- **The [licence](https://archaeoscape.ai/data/2024/) forbids it.** A user "may not attempt to identify the location of any part" of the data, and may not share "any portion" of it. Commercial use is also forbidden.

So this is not a "load it yourself" source either. A researcher who is given access may study the tiles as plain pictures on their own computer. Placing them back on the map would break the licence.

The [code](https://github.com/archaeoscape-ai/archaeoscape) is open (Apache 2.0). The data is not part of it.

### KALC and CALI

KALC (2012) and CALI (2015) are the two helicopter surveys of the Khmer sites. The Commission's page says CALI produced maps of "every major archaeological landscape in Cambodia".

- **Who holds it:** EFEO, whose laboratory [maintains the data](https://archaeoscape.ai/). Who else owns a share is not published. The paper [lists the funders](https://arxiv.org/abs/2412.05203): the ERC, the University of Sydney, the World Monuments Fund, APSARA's Japanese partner team and others.
- **Searched without result:** Zenodo, Figshare, Harvard Dataverse, Nakala, Hugging Face, OpenAerialMap, OpenTopography, ArcGIS Online and Open Development Mekong.
- **The old project site**, `angkorlidar.org`, no longer answers.
- **EFEO's web maps:** the Commission's page says the data is shared "through dedicated web platforms" with partners and researchers. The [published code](https://github.com/archaeoscape-ai/geomaps) of the current viewer asks for a login. An [older viewer](https://archaeoscape-ai.github.io/archweb_maps/) is still online, but its lidar tiles are gone: the store that held them does not exist any more. It drew shaded pictures, never heights.

### DEEPFOREST

It is a French national project (ANR), not a European one. It [started in October 2025 for 48 months](https://anr.fr/Project-ANR-25-CE56-6071), with EFEO, IRD, the LIGM computer science laboratory and LSCE. It trains models on the existing lidar, photos and satellite images, to link old settlements with the forest of today. Its page promises no data release and gives no date.

The name is shared with [DeepForest](https://github.com/weecology/DeepForest), a tree detection library that has nothing to do with it.

### What is open over Angkor

Copernicus GLO-30 is better here than its 30 m suggests, because the ground is flat and the works are huge. In a test picture stretched from 13 to 45 m, these can be read:

- the banks of the West and East Baray;
- the moats of Angkor Thom and Angkor Wat;
- the tank of Preah Khan with the Neak Pean island;
- the hill of Phnom Bakheng;
- the long dykes south of the East Baray.

Small ponds, streets and house mounds cannot. That is what the lidar added.

To see it, choose "Global - Copernicus GLO-30 DSM 30m" or the default terrain, go to 13.43, 103.87 at zoom 12, and set the colour range to about 12 to 45 m. [Mapterhorn](https://mapterhorn.com) has tiles down to zoom 12 at Angkor, Koh Ker, Sukhothai, Borobudur, Vat Phu, Mỹ Sơn, Bagan and Anuradhapura, and nothing finer.

| Other global or national model | Why not here |
|---|---|
| [GEDTM30](https://doi.org/10.5281/zenodo.14900180), CC BY 4.0, in the library | Meant as bare ground, but noisy under the trees of Angkor Thom. GLO-30 shows more |
| [FABDEM](https://data.bris.ac.uk/data/dataset/s5hqmjcdj8yo2ibzi9b4ew3sn), trees and buildings removed | CC BY-NC-SA 4.0: no commercial use |
| SRTM and ASTER cut to Cambodia on [Open Development](https://data.opendevelopmentcambodia.net/en/dataset/srtm-shuttle-radar-topography-mission) | The same 30 m global files, older |
| [DEMNAS](https://tanahair.indonesia.go.id/portal-web/unduh/demnas), Indonesia, about 8 m | Needs an account. Its licence was not found |

### The neighbours

| Place | What was found |
|---|---|
| Muara Jambi, Sumatra | [Flown in 2019](https://www.kompas.com/sains/read/2020/11/28/200000523/teknologi-lidar-bantu-arkeolog-ungkap-misteri-percandian-muarajambi?page=all), and [used in a paper](https://iopscience.iop.org/article/10.1088/1755-1315/1127/1/012012). No download found |
| Bagan, Myanmar | [A GIS package by the Zamani Project](https://zivahub.uct.ac.za/articles/dataset/Geospatial_data_of_Bagan_heritage_site/32789832), 18.4 GB, no login. Photos, plans and temple outlines. Its only elevation is ASTER at 30 m, and the page states no licence |
| Si Thep, Thailand | [Permission for a drone lidar survey was withdrawn](https://www.southeastasianarchaeology.com/2022/02/01/fine-arts-department-disallows-scanning-of-si-thep-historical-park/) in 2022 |
| Sambor Prei Kuk, Mỹ Sơn, Vat Phu, Plain of Jars, Borobudur, Trowulan, Anuradhapura | No open elevation finer than 30 m found |

### What would change this

Only an agreement with EFEO, and through EFEO with the authorities of each country. A modest request would be a shaded picture, or a 5 m model, of the parts everybody knows: Angkor Wat, Angkor Thom and the barays. The paper itself notes that famous temples "are already under close protection". Nobody has been contacted.

Someone who already holds such data with permission can open it in the app as their own source: a COG, a PMTiles archive, a tile address or a WMS.
