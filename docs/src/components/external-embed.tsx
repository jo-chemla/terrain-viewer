'use client';

// Someone else's live demo in a docs page, for MDX:
//
//   <ExternalEmbed href="https://example.org/demo" title="Roof gallery" credit="MapLibre, BSD 2-Clause" creditHref="https://github.com/..." />
//
// The demo loads by itself once the reader scrolls near it: these are WebGL or
// WebAssembly, and a reader of the top of the page should not pay for one.
// Closing it removes the iframe and frees its GPU context. Only for a site whose headers allow framing (no
// X-Frame-Options, no CSP frame-ancestors) and whose licence is open; the
// credit is always shown. Our own app has its own component, app-embed.tsx.
import { ArrowUpRight, Play, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const linkClass = 'font-medium underline underline-offset-4 decoration-fd-primary/40 hover:decoration-fd-primary text-fd-foreground';

export function ExternalEmbed({
  href,
  title,
  credit,
  creditHref,
}: {
  href: string;
  title: string;
  /** Who made it, and its licence. */
  credit: string;
  /** The project's page or repository. */
  creditHref: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const host = new URL(href).hostname;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const seen = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      seen.disconnect();
      setLoaded(true);
    }, { rootMargin: '300px' });
    if (box.current) seen.observe(box.current);
    return () => seen.disconnect();
  }, []);

  return (
    <figure className="not-prose my-8">
      <div
        ref={box}
        className="relative w-full overflow-hidden rounded-lg border border-fd-border bg-fd-muted shadow-sm"
        // One height, loaded or not: the page must not move under the reader.
        style={{ height: 'clamp(420px, 75vh, 640px)' }}
      >
        {loaded ? (
          <iframe
            src={href}
            title={title}
            sandbox="allow-scripts allow-same-origin allow-popups"
            allow="fullscreen"
            allowFullScreen
            referrerPolicy="no-referrer"
            className="absolute inset-0 h-full w-full border-0"
          />
        ) : (
          <button
            type="button"
            onClick={() => setLoaded(true)}
            className="group absolute inset-0 flex h-full w-full cursor-pointer flex-col items-center justify-center gap-3 p-4 text-center"
          >
            <span className="max-w-full break-words text-base font-semibold text-fd-foreground">{title}</span>
            <span className="inline-flex items-center gap-2 rounded-lg bg-fd-primary px-4 py-2.5 text-sm font-semibold text-fd-primary-foreground shadow-sm transition-opacity group-hover:opacity-90">
              <Play className="size-4" />
              Load the demo
            </span>
            <span className="text-xs text-fd-muted-foreground">Loads a page from {host}</span>
          </button>
        )}
      </div>
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fd-muted-foreground">
        <a className={linkClass} href={creditHref} target="_blank" rel="noopener">{credit}</a>
        <a className={linkClass} href={href} target="_blank" rel="noopener">
          Open in a new tab
          <ArrowUpRight className="ms-0.5 inline size-3.5 opacity-70" />
        </a>
        {loaded ? (
          <button type="button" className={`${linkClass} inline-flex items-center`} onClick={() => setLoaded(false)}>
            <X className="me-0.5 size-3.5 opacity-70" />
            Close the demo
          </button>
        ) : null}
      </figcaption>
    </figure>
  );
}
