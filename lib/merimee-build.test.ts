// The Mérimée overlay's build (scripts/build-merimee-vectors.mjs): the
// Ministry's pipe-separated export read into compact GeoJSON points.
import test from "node:test"
import assert from "node:assert/strict"
import { buildMerimee, KEYS, parseDelimited, protectionOf, protectionYear } from "../scripts/build-merimee-vectors.mjs"
import { expandCompactGeoJSON, findVectorSource } from "./vector-sources"

const HEADER = ["Reference", "Titre_editorial_de_la_notice", "Denomination_de_l_edifice", "Commune_forme_index", "Departement_format_numerique", "Typologie_de_la_protection", "Date_et_typologie_de_la_protection", "Format_abrege_du_siecle_de_construction", "Domaine", "Lieudit", "coordonnees_au_format_WGS84"]
const row = (...v: string[]) => v.map((x) => `"${x.replaceAll('"', '""')}"`).join("|")

test("parseDelimited: quotes, separators and line breaks inside a field", () => {
  const rows = [...parseDelimited('a|b\r\n"x|y"|"line 1\nline 2"\n"say ""hi"""|z\n')]
  assert.deepEqual(rows, [["a", "b"], ["x|y", "line 1\nline 2"], ['say "hi"', "z"]])
})

test("protection and its year from the register's wording", () => {
  assert.equal(protectionOf("classé MH partiellement ; inscrit MH"), "classé et inscrit")
  assert.equal(protectionOf("inscrit MH"), "inscrit")
  assert.equal(protectionOf(""), "")
  assert.equal(protectionYear("1998/09/21 : inscrit MH"), 1998)
  assert.equal(protectionYear("date inconnue"), undefined)
})

test("buildMerimee: placed records become compact points the app expands", () => {
  const csv = [HEADER.join("|"),
    row("PA54000015", "Site archéologique de hauteur fortifié", "oppidum;site archéologique", "Messein", "54", "inscrit MH", "1998/09/21 : inscrit MH", "Préhistoire", "site archéologique", "", "48.618051, 6.146243"),
    row("PA00000001", "Église", "église", "Ailleurs", "01", "classé MH", "1906/01/01 : classé MH", "", "", "", ""),
    row("IA00000002", "Not a protection record", "", "", "", "", "", "", "", "", "45, 3"),
  ].join("\n")
  const { collection, total, unplaced } = buildMerimee(csv)
  assert.equal(total, 2)
  assert.equal(unplaced, 1)
  assert.deepEqual(collection.keys, KEYS)
  assert.deepEqual(collection.features[0].geometry, { type: "Point", coordinates: [6.14624, 48.61805] })
  const full = expandCompactGeoJSON(collection as unknown as { features: unknown[] }) as unknown as { features: { properties: Record<string, unknown> }[] }
  assert.deepEqual(full.features[0].properties, { ref: "PA54000015", name: "Site archéologique de hauteur fortifié", kind: "oppidum;site archéologique", commune: "Messein", dept: "54", protection: "inscrit", year: 1998, century: "Préhistoire", domain: "site archéologique" })
})

test("the library entries: Mérimée (compact file of the app) and the cadastre outlines", () => {
  const m = findVectorSource("merimee-monuments-historiques")!
  assert.equal(m.format, "compact")
  assert.equal(m.url, "/vector/merimee-monuments-historiques.geojson")
  assert.deepEqual(m.categories!.map((c) => c.field), ["protection", "protection", "protection"])
  const c = findVectorSource("ign-cadastre-parcelles")!
  assert.deepEqual(c.sourceLayers, ["parcelle"])
  assert.equal(c.polygonFill, false)
})
