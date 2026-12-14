import fs from "node:fs";
import path from "node:path";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import movedPages from "@/lib/moved-pages.json";

// CHANGELOG.md lives at the repo root (one level up from docs/), and is the
// single source of truth the app's own Settings dialog parses too — see
// lib/changelog.ts there. This mirrors that regex, but only ever surfaces
// the heading/date/TL;DR — never the Features/Bug Fixes prose below it,
// which is written for dev-me, not docs readers.
const HEADING_RE = /^# Changelog(?:\s*—\s*(.+))?\s*$/gm;
const RELEASED_RE = /<!--\s*released:\s*(\S+?)\s*-->/;
const TLDR_RE = /^#### TL;DR\s*\n([\s\S]*?)(?=\n#{1,4} |(?![\s\S]))/m;

interface ChangelogEntry {
  heading: string;
  releasedDate: string;
  tldrMarkdown: string;
}

function normalizeTldr(tldr: string): string {
  return tldr.startsWith("- ") ? tldr : `- ${tldr}`;
}

function parseChangelog(text: string): ChangelogEntry[] {
  // One entry per `<!-- released -->` marker: a "# Changelog — title" heading
  // groups several days (each its own marker, TL;DR and Details), and the
  // title is shared by them. A heading with no marker is still one entry,
  // with an empty releasedAt (the test flags it).
  const headingMatches = [...text.matchAll(HEADING_RE)];
  const out: ChangelogEntry[] = [];
  headingMatches.forEach((match, i) => {
    const start = match.index ?? 0;
    const end = i + 1 < headingMatches.length ? (headingMatches[i + 1].index ?? text.length) : text.length;
    const section = text.slice(start, end);
    const heading = (match[1] ?? "").trim();
    const marks = [...section.matchAll(new RegExp(RELEASED_RE.source, "g"))];
    const parts = marks.length
      ? marks.map((m, k) => ({ releasedAt: m[1], body: section.slice(m.index ?? 0, k + 1 < marks.length ? (marks[k + 1].index ?? section.length) : section.length) }))
      : [{ releasedAt: "", body: section }];
    for (const { releasedAt, body } of parts) {
      const tldrMatch = body.match(TLDR_RE);
      out.push({
      heading,
      releasedDate: releasedAt.slice(0, 10),
      tldrMarkdown: tldrMatch ? normalizeTldr(tldrMatch[1].trim()) : "",
      });
    }
  });
  return out;
}

// CHANGELOG.md links docs pages as /docs/features/tools, and older entries
// name pages that moved since; the static export serves /docs/features/tools/
// (trailingSlash), so both forms answered a redirect (Search Console's "Page
// with redirect" and, before the redirect pages, "Not found", the changelog
// as referring page). A docs page address is rewritten to the current page
// with its slash; files keep theirs.
const MOVED: Record<string, string> = movedPages;
const withDocsSlash = (href?: string) => {
  if (!href) return href;
  const m = href.match(/^((?:https:\/\/terrain-viewer\.iconem\.com)?\/docs\/)([^?#]*?)\/?([?#].*)?$/);
  if (!m || /\.[a-z0-9]+$/i.test(m[2])) return href;
  const slug = MOVED[m[2]] ?? m[2];
  return `${m[1]}${slug ? slug + '/' : ''}${m[3] ?? ''}`;
};

const markdownComponents = {
  ul: ({ children }: any) => <ul className="list-disc pl-4 space-y-1.5 text-sm text-fd-muted-foreground">{children}</ul>,
  strong: ({ children }: any) => <strong className="font-semibold text-fd-foreground">{children}</strong>,
  code: ({ children }: any) => <code className="bg-fd-muted px-1 rounded text-xs">{children}</code>,
  a: ({ href, children }: any) => <a href={withDocsSlash(href)} target="_blank" rel="noopener noreferrer" className="underline">{children}</a>,
  // eslint-disable-next-line @next/next/no-img-element
  img: ({ src, alt }: any) => <img src={src} alt={alt} className="rounded border max-w-full my-2" />,
};

const entryId = (e: ChangelogEntry) => `${e.releasedDate}-${e.heading}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

function loadEntries(): ChangelogEntry[] {
  const raw = fs.readFileSync(path.join(process.cwd(), "..", "CHANGELOG.md"), "utf-8");
  return parseChangelog(raw).filter((e) => e.tldrMarkdown);
}

/** Fumadocs table-of-contents items for the changelog page: one per release,
 *  "date — title", pointing at the entry heading's id (the page's MDX has no
 *  headings of its own, the entries are rendered from CHANGELOG.md). */
export function changelogToc(): { title: string; url: string; depth: number }[] {
  return loadEntries().map((e) => ({ title: `${e.releasedDate} — ${e.heading}`, url: `#${entryId(e)}`, depth: 2 }));
}

export function ChangelogList() {
  const entries = loadEntries();

  return (
    <div className="space-y-8">
      {entries.map((entry) => (
        <div key={entry.releasedDate + entry.heading}>
          <h3 id={entryId(entry)} className="text-base font-semibold scroll-mt-24">
            <span className="text-fd-muted-foreground font-normal mr-2">{entry.releasedDate}</span>
            {entry.heading}
          </h3>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {entry.tldrMarkdown}
          </ReactMarkdown>
        </div>
      ))}
    </div>
  );
}
