'use client';

// The app itself, live in a docs page, for MDX:
//
//   <AppEmbed href="/?appMode=historical&lat=25.2&lng=55.27&zoom=10" title="Dubai, 1990 against 2016" />
//
// Loaded with the page by default. `folded` shows a card instead (the
// page's picture, `image`, a /screenshots/... path like a prose image, or
// just the title, and a button) and only inserts the iframe once the reader
// asks for it, so the page pays for the app (its bundle, WebGL, the tiles)
// on demand: for a page with a heavy view, or a second map lower down.
// "Close the map" removes the iframe again and frees its WebGL context.
//
// `href` is root-relative like OpenInApp's: the app is at the root of
// whichever host serves these docs (terrain-viewer.iconem.com,
// historical-satellite.iconem.com, or the app's dev server, which proxies
// /docs), so the same page works on both sites and in development. A plain
// iframe src is not touched by Next's basePath.
//
// The iframe shares the app's origin, so whatever the address leaves out
// comes from the reader's own last visit (localStorage): every href states
// its appMode (the historical host otherwise opens in historical mode), and
// the embed states the sidebar: hidden (`sidebarCollapsed=true`), or shown
// with `sidebar` (`sidebarCollapsed=false`), unless the link already says.
// To land on a part of the sidebar, the href carries `openSections=` and
// `scrollTo=` (see the app's URL reference). The full-screen link opens the
// address as written.
import { ArrowUpRight, Map as MapIcon, X } from 'lucide-react';
import { useState } from 'react';

const linkClass = 'font-medium underline underline-offset-4 decoration-fd-primary/40 hover:decoration-fd-primary text-fd-foreground';

function embedSrc(href: string, sidebar: boolean) {
  if (/[?&]sidebarCollapsed=/.test(href)) return href;
  return `${href}${href.includes('?') ? '&' : '?'}sidebarCollapsed=${sidebar ? 'false' : 'true'}`;
}

export function AppEmbed({
  href,
  title,
  image,
  folded = false,
  sidebar = false,
  caption,
}: {
  href: string;
  title: string;
  /** A picture of the same view, e.g. "/screenshots/river-rem.jpg" (served under /docs). */
  image?: string;
  /** Start as a card with a button; the iframe loads on click. */
  folded?: boolean;
  /** Keep the app's sidebar in the embed (hidden by default). */
  sidebar?: boolean;
  /** One line under the map. */
  caption?: string;
}) {
  const [loaded, setLoaded] = useState(!folded);
  const src = embedSrc(href, sidebar);
  const poster = image && image.startsWith('/') && !image.startsWith('/docs/') ? `/docs${image}` : image;
  const fullscreen = (
    <a className={linkClass} href={href} target="_blank" rel="noopener nofollow">
      Open full screen in the app
      <ArrowUpRight className="ms-0.5 inline size-3.5 opacity-70" />
    </a>
  );

  return (
    <figure className="not-prose my-6">
      {/* Height: most of a phone screen, capped on a desktop one. */}
      <div className="relative w-full overflow-hidden rounded-lg border bg-fd-muted" style={{ height: 'clamp(320px, 70vh, 600px)' }}>
        {loaded ? (
          <iframe
            src={src}
            title={title}
            allow="fullscreen; clipboard-write; geolocation"
            allowFullScreen
            className="absolute inset-0 h-full w-full border-0"
          />
        ) : (
          <button
            type="button"
            onClick={() => setLoaded(true)}
            className="group absolute inset-0 flex h-full w-full cursor-pointer flex-col items-center justify-center gap-3 p-6 text-center"
            aria-label={`Load the interactive map: ${title}`}
          >
            {poster ? (
              <img src={poster} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover opacity-60 transition-opacity group-hover:opacity-75" />
            ) : null}
            <span className="relative max-w-[90%] break-words rounded-md bg-fd-background/85 px-3 py-1.5 text-base font-semibold text-fd-foreground shadow-sm">{title}</span>
            <span className="relative inline-flex items-center gap-2 rounded-lg bg-fd-primary px-4 py-2.5 text-sm font-semibold text-fd-primary-foreground shadow-sm transition-opacity group-hover:opacity-90">
              <MapIcon className="size-4" />
              Load the interactive map
            </span>
            <span className="relative rounded bg-fd-background/70 px-2 py-0.5 text-xs text-fd-muted-foreground">Loads the full app in the page</span>
          </button>
        )}
      </div>
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fd-muted-foreground">
        {caption ? <span className="min-w-0 break-words">{caption}</span> : null}
        {fullscreen}
        {loaded ? (
          <button type="button" className={`${linkClass} inline-flex items-center`} onClick={() => setLoaded(false)}>
            <X className="me-0.5 size-3.5 opacity-70" />
            Close the map
          </button>
        ) : null}
      </figcaption>
    </figure>
  );
}
