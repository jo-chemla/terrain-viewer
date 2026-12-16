"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Copy, ExternalLink, Search } from "lucide-react";
import data from "@/generated/attribution.json";

// The Attribution page's list: src/generated/attribution.json, written from
// the app's own source records by docs/scripts/build-attribution.mjs
// (lib/attribution-list.ts) before every docs build. Sources that share a
// credit, a licence and a place are one row, with every name in it.
// `?q=` in the page's address fills the search box.

type Row = {
  id: string; name: string; kind: string; place: string; credit?: string; note?: string; ourWording?: boolean;
  licence?: string; licenceUrl?: string; infoUrl?: string; doi?: string; flags: string[];
};
type Merged = Omit<Row, "name" | "id" | "infoUrl" | "doi"> & { key: string; sources: { id: string; name: string; infoUrl?: string; doi?: string }[]; haystack: string };

import { ATTRIBUTION_GROUPS, kindHeading } from "./attribution-groups";

// label, what it means, and whether it can stop a publication (amber) or only adds a duty (grey).
const FLAGS: Record<string, [label: string, title: string, stop: boolean]> = {
  "non-commercial": ["Non-commercial", "Not for commercial use, or only with a licence from the provider", true],
  "commercial-limits": ["Commercial use limited", "The provider limits commercial uses: read its guidelines first", true],
  "no-resale": ["No re-sale", "Any use except selling the data", true],
  "no-derivatives": ["No derivatives", "Publish it unmodified only", true],
  "viewing-only": ["Viewing only", "The provider does not allow publishing it without its written permission", true],
  restricted: ["Restricted", "Only some users may access it at all", true],
  unstated: ["Licence not stated", "The provider states no licence: ask before publishing", true],
  "share-alike": ["Share-alike", "A map or dataset adapted from it goes out under the same licence", false],
  "provider-terms": ["Provider's terms", "Published under the provider's own terms of service, not an open licence", false],
  key: ["Key required", "Needs an account or key: your own contract with the provider applies", false],
  "domain-locked": ["Domain-locked", "Served to this app's own sites only", false],
};

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const MERGED: Merged[] = (() => {
  const out = new Map<string, Merged>();
  for (const r of data as Row[]) {
    const key = [r.kind, r.place, r.credit ?? r.note ?? r.id, r.licence, r.flags.join()].join("\u0000");
    const { id, name, infoUrl, doi, ...rest } = r;
    const m = out.get(key) ?? { ...rest, key, sources: [], haystack: "" };
    m.sources.push({ id, name, infoUrl, doi });
    out.set(key, m);
  }
  for (const m of out.values()) m.haystack = fold([m.place, m.credit, m.note, m.licence, ...m.flags.map((f) => FLAGS[f]?.[0]), ...m.sources.flatMap((s) => [s.name, s.id])].filter(Boolean).join(" "));
  return [...out.values()];
})();

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button" aria-label={done ? "Copied" : `Copy the credit line: ${text.slice(0, 80)}`} title="Copy the credit line"
      onClick={() => navigator.clipboard.writeText(text).then(() => setDone(true), () => {})}
      className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-fd-border text-fd-muted-foreground hover:bg-fd-accent hover:text-fd-accent-foreground"
    >
      {done ? <Check className="size-3.5 text-green-600 dark:text-green-400" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
    </button>
  );
}

function Flag({ id }: { id: string }) {
  const [label, title, stop] = FLAGS[id] ?? [id, id, false];
  return (
    <span title={title} className={`inline-block rounded-full border px-2 py-px text-[11px] leading-4 ${stop ? "border-amber-600/40 bg-amber-500/10 text-amber-800 dark:border-amber-400/40 dark:text-amber-300" : "border-fd-border text-fd-muted-foreground"}`}>{label}</span>
  );
}

const link = "underline decoration-fd-muted-foreground/50 underline-offset-2 hover:decoration-fd-foreground";

function SourceNames({ sources }: { sources: Merged["sources"] }) {
  const line = (s: Merged["sources"][number]) => (
    <li key={s.id} className="break-words">
      {s.infoUrl ? <a href={s.infoUrl} target="_blank" rel="noopener noreferrer" className={link}>{s.name}</a> : s.name}
      {s.doi ? <>{" "}<a href={`https://doi.org/${s.doi}`} target="_blank" rel="noopener noreferrer" title={`Cite doi:${s.doi}`} className={`text-xs text-fd-muted-foreground ${link}`}>DOI</a></> : null}
    </li>
  );
  const [first, rest] = sources.length > 4 ? [sources.slice(0, 3), sources.slice(3)] : [sources, []];
  return (
    <>
      <ul className="space-y-1">{first.map(line)}</ul>
      {rest.length ? (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs text-fd-muted-foreground">{rest.length} more with the same credit</summary>
          <ul className="mt-1 space-y-1">{rest.map(line)}</ul>
        </details>
      ) : null}
    </>
  );
}

const GRID = "md:grid md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)_minmax(0,4fr)] md:gap-4";
const mobileLabel = "mb-0.5 text-[11px] font-medium text-fd-muted-foreground md:hidden";

function RowView({ r }: { r: Merged }) {
  return (
    <div className={`space-y-2 border-t border-fd-border px-3 py-3 text-sm md:space-y-0 ${GRID}`}>
      <div className="min-w-0"><SourceNames sources={r.sources} /></div>
      <div className="min-w-0">
        <div className={mobileLabel}>Credit line</div>
        {r.credit ? (
          <div className="flex items-start gap-2">
            <p className="min-w-0 flex-1 break-words">{r.credit}</p>
            <CopyButton text={r.credit} />
          </div>
        ) : r.note ? null : <p className="text-amber-800 dark:text-amber-300">Not found, ask the provider</p>}
        {r.note ? <p className="mt-1 break-words text-xs text-fd-muted-foreground">{r.note}</p> : null}
        {r.ourWording ? <p className="mt-1 text-xs text-fd-muted-foreground">Our wording (name and licence). The agency may ask for its own: see its page.</p> : null}
      </div>
      <div className="min-w-0">
        <div className={mobileLabel}>Licence</div>
        {r.licence ? (
          <p className="break-words">
            {r.licenceUrl ? <a href={r.licenceUrl} target="_blank" rel="noopener noreferrer" className={link}>{r.licence}<ExternalLink className="ml-1 inline size-3 align-baseline text-fd-muted-foreground" aria-hidden /></a> : r.licence}
          </p>
        ) : r.credit || !r.note ? null : <p className="text-fd-muted-foreground">Set by each item</p>}
        {r.flags.length ? <div className="mt-1.5 flex flex-wrap gap-1">{r.flags.map((f) => <Flag key={f} id={f} />)}</div> : null}
      </div>
    </div>
  );
}

export function AttributionTable() {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [onlyStops, setOnlyStops] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q");
    if (q) setQuery(q);
  }, []);

  const shown = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    return MERGED.filter((r) => (kind === "all" || r.kind === kind) && (!onlyStops || r.flags.some((f) => FLAGS[f]?.[2])) && words.every((w) => r.haystack.includes(w)));
  }, [query, kind, onlyStops]);
  const count = shown.reduce((n, r) => n + r.sources.length, 0);

  return (
    <div className="not-prose my-6">
      <div className="sticky top-(--fd-docs-row-1,0px) z-10 -mx-1 space-y-2 bg-fd-background px-1 py-2 md:top-(--fd-docs-row-2,0px)">
        <label className="flex items-center gap-2 rounded-lg border border-fd-border bg-fd-card px-3 py-2 focus-within:ring-2 focus-within:ring-fd-ring">
          <Search className="size-4 shrink-0 text-fd-muted-foreground" aria-hidden />
          <input
            type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search the sources"
            placeholder="Source, country, provider or licence" className="w-full min-w-0 bg-transparent text-base outline-none md:text-sm"
          />
        </label>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind of source" className="min-w-0 max-w-full cursor-pointer rounded-md border border-fd-border bg-fd-card px-2 py-1">
            <option value="all">Every kind</option>
            {ATTRIBUTION_GROUPS.map((g) => g.kinds.length > 1
              ? <optgroup key={g.id} label={g.label}>{g.kinds.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</optgroup>
              : <option key={g.id} value={g.kinds[0][0]}>{g.label}</option>)}
          </select>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={onlyStops} onChange={(e) => setOnlyStops(e.target.checked)} className="cursor-pointer" />
            Check before publishing
          </label>
          <span aria-live="polite" className="text-xs text-fd-muted-foreground">{count} of {data.length} sources</span>
        </div>
      </div>
      {shown.length ? null : <p className="py-6 text-sm text-fd-muted-foreground">No source matches. Your own source is credited as its provider asks.</p>}
      {ATTRIBUTION_GROUPS.filter((g) => shown.some((r) => g.kinds.some(([k]) => k === r.kind))).map((g) => (
        <section key={g.id} className="mt-8">
          <h3 id={g.id} className="scroll-mt-48 text-xl font-semibold">{g.label}</h3>
      {g.kinds.map(([k, label]) => {
        const rows = shown.filter((r) => r.kind === k);
        if (!rows.length) return null;
        const places = [...new Set(rows.map((r) => r.place))];
        return (
          <div key={k} className="mt-3">
            {g.kinds.length > 1 ? <h4 id={kindHeading(k)} className="mb-2 mt-5 scroll-mt-48 text-base font-semibold">{label}</h4> : null}
            <div className="rounded-lg border border-fd-border">
              <div className={`hidden rounded-t-lg bg-fd-muted px-3 py-2 text-xs font-medium ${GRID}`}>
                <span>Source</span><span>Credit line</span><span>Licence and conditions</span>
              </div>
              {places.map((p) => (
                <div key={p}>
                  <h5 className="border-t border-fd-border bg-fd-muted/50 px-3 py-1.5 text-sm font-medium first:rounded-t-lg">{p}</h5>
                  {rows.filter((r) => r.place === p).map((r) => <RowView key={r.key} r={r} />)}
                </div>
              ))}
            </div>
          </div>
        );
      })}
        </section>
      ))}
    </div>
  );
}
