import defaultMdxComponents from 'fumadocs-ui/mdx';
import type { MDXComponents } from 'mdx/types';
import { Mermaid } from '@/components/mermaid';
import { LinkButtons, OpenInApp } from '@/components/open-in-app';
import { AppEmbed } from '@/components/app-embed';
import { Camera } from 'lucide-react';

// Static asset paths (as opposed to other docs pages) are authored
// root-relative from the main app's perspective, e.g.
// /maplibre-raster-dem-wms-float32-generic.html in credits.mdx — a file the
// main app itself serves from its own public/, not a docs route. Every real
// docs page link is extension-less, so this only ever matches those asset
// hrefs. fumadocs-ui's default `a` wraps root-relative hrefs in next/link,
// which prepends this app's basePath ("/docs") — wrong for a path that's
// meant to escape the docs subtree entirely, so those get a plain,
// untouched anchor instead.
const STATIC_ASSET_RE = /\.[a-z0-9]+$/i

const DefaultA = defaultMdxComponents.a;

// "/?lat=..." is a link into the app at the host's root, not a docs route:
// a plain anchor (next/link would send it to /docs/?...), opened in a new
// tab, and nofollow, since every query string is the same single-page app to
// a search engine. A static asset path gets a plain anchor too. Wraps
// whatever `a` a page passes in: [...slug]/page.tsx replaces the default
// with fumadocs' createRelativeLink, which went through next/link and sent
// every app link of a markdown table to /docs/?... (2026-12-01), so the page
// wraps its own `a` with this as well.
export function withAppLinks(Fallback: any) {
  return function AppAwareLink({ href, ...props }: any) {
    if (typeof href === 'string' && href.startsWith('/?')) return <a href={href} target="_blank" rel="noopener nofollow" {...props} />;
    if (typeof href === 'string' && href.startsWith('/') && STATIC_ASSET_RE.test(href)) return <a href={href} {...props} />;
    return <Fallback href={href} {...props} />;
  };
}
const DefaultImg = defaultMdxComponents.img;

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    a: withAppLinks(DefaultA),
    // Marks every prose image click-to-open in the page's shared
    // LightboxProvider (see [...slug]/page.tsx and lightbox.tsx) — looping
    // left/right arrow-key navigation across all images on the page.
    // Images are authored as /screenshots/... (public/) and left as such by
    // the remark-image plugin (useImport: false in source.config.ts); the
    // basePath goes in here, since next/image leaves a plain string src
    // alone. A src already under /docs/ is kept.
    //
    // Each one carries a small muted "Screenshot" tag in its corner, so a
    // still picture is never mistaken for a live <AppEmbed> map (which has
    // a primary-colored frame and a "Live map" tab). The wrapper is a span
    // (it sits in remark's <p>) and takes the image's vertical margin, so
    // the tag stays on the picture's corner; lightbox.tsx finds the caption
    // after the <p> through [data-screenshot].
    img: ({ src, ...props }: any) => (
      <span data-screenshot="" className="relative my-6 block w-fit max-w-full">
        <DefaultImg
          {...props}
          src={typeof src === 'string' && src.startsWith('/') && !src.startsWith('/docs/') ? `/docs${src}` : src}
          data-lightbox=""
          className={[props.className, 'cursor-zoom-in !my-0'].filter(Boolean).join(' ')}
        />
        {typeof src === 'string' && src.includes('/screenshots/') ? <span className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-fd-background/80 px-2 py-0.5 text-[11px] font-medium leading-4 text-fd-muted-foreground shadow-sm backdrop-blur-sm">
          <Camera className="size-3" aria-hidden />
          Screenshot
        </span> : null}
      </span>
    ),
    Mermaid,
    OpenInApp,
    AppEmbed,
    LinkButtons,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
