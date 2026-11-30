// The "Cite" line of a source with a published dataset DOI or paper
// (SourceEntryBase.citation / .doi): the DOI as a doi.org link and a button
// that copies the recommended citation. Shown wherever a source's
// attribution and licence are: Source Info, the details dialog, the vector
// overlay's info popover, the Library rows.
import type React from "react"
import { useEffect, useState } from "react"
import { Check, Copy } from "lucide-react"
import { bareDoi, doiUrl } from "@/lib/source-schema"
import customSources from "@/lib/custom-sources.json"
import { Tip } from "@/components/ui/tooltip"

export function hasCitation(source: { citation?: string; doi?: string } | null | undefined): boolean {
  return !!(source?.citation?.trim() || source?.doi?.trim())
}

type Cited = { id?: string; citation?: string; doi?: string }
const LIBRARY_CITATIONS = new Map<string, Cited>(
  Object.values(customSources as unknown as Record<string, Cited[]>)
    .filter(Array.isArray)
    .flat()
    .filter((e) => e.id && (e.citation || e.doi))
    .map((e) => [e.id!, { citation: e.citation, doi: e.doi }]),
)

/** The source with the Library's citation and DOI when its own copy has
 *  neither: a source added from the Library is a snapshot of the entry, and
 *  one added before 2026-11-29 predates the two fields. The record is static,
 *  so the Cite line shows at once, whatever the source's tiles are doing. */
export function withLibraryCitation<T extends Cited>(source: T): T {
  if (hasCitation(source) || !source.id) return source
  const lib = LIBRARY_CITATIONS.get(source.id)
  return lib ? { ...source, citation: lib.citation, doi: lib.doi } : source
}

/** Copies `text`, and says so for a moment on the button. */
function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])
  return [copied, (text) => { navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {}) }]
}

/** The copy button alone: copies the citation, or the DOI link without one. */
export const CiteCopyButton: React.FC<{ citation?: string; doi?: string }> = ({ citation, doi }) => {
  const [copied, copy] = useCopy()
  const text = citation?.trim() || (doi ? doiUrl(doi) : "")
  if (!text) return null
  return (
    <Tip content={citation ? `Copy the citation: ${citation}` : "Copy the DOI link"}><button
      type="button"
      className="inline-flex items-center gap-0.5 shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
      aria-label={citation ? "Copy the citation" : "Copy the DOI link"}
      onClick={(e) => { e.stopPropagation(); copy(text) }}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      <span>{copied ? "copied" : "copy"}</span>
    </button></Tip>
  )
}

/** "Cite: 10.xxxx/… [copy]". `label` false leaves the "Cite" word out (a
 *  row that already has it as its key). */
export const SourceCite: React.FC<{ citation?: string; doi?: string; className?: string; label?: boolean }> = ({ citation, doi, className, label = true }) => {
  if (!hasCitation({ citation, doi })) return null
  return (
    <span className={className ?? "inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0"}>
      {label && <span className="font-medium text-foreground/80">Cite:</span>}
      {doi
        ? <Tip content={citation || doiUrl(doi)}><a href={doiUrl(doi)} target="_blank" rel="noopener noreferrer" className="underline break-all">doi:{bareDoi(doi)}</a></Tip>
        : <span className="min-w-0 break-words">{citation}</span>}
      <CiteCopyButton citation={citation} doi={doi} />
    </span>
  )
}
