// What the app reads of an IIIF Georeference Annotation (Allmaps): its
// control points, each a GeoJSON point with the pixel it pins in
// `properties.resourceCoords`. Untrusted JSON: every field optional, the
// coordinates checked where they are read.
export interface GeorefGcpFeature {
  properties?: { resourceCoords?: unknown }
  geometry?: { coordinates?: unknown }
}
export interface GeorefAnnotation { type?: string; body?: { features?: GeorefGcpFeature[] } }
export interface GeorefAnnotationPage { type: "AnnotationPage"; items?: GeorefAnnotation[] }

/** The annotations of an answer: the page's items, or the one annotation. */
export function annotationsOf(d: GeorefAnnotation | GeorefAnnotationPage | null | undefined): GeorefAnnotation[] {
  if (!d) return []
  return d.type === "AnnotationPage" ? (d as GeorefAnnotationPage).items ?? [] : [d as GeorefAnnotation]
}
