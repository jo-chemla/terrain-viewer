import defaultMdxComponents from 'fumadocs-ui/mdx';
import type { MDXComponents } from 'mdx/types';
import { Mermaid } from '@/components/mermaid';
import { LinkButtons, OpenInApp } from '@/components/open-in-app';
import { AppEmbed } from '@/components/app-embed';
import { ExternalEmbed } from '@/components/external-embed';
import { SunEstimatorEmbed } from '@/components/sun-estimator-embed';
import { ImageSwitch } from '@/components/image-switch';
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
    // Each one carries a small muted "Screenshot" tab on its top edge, so a
    // still picture is never mistaken for a live <AppEmbed> map (which has
    // a primary-colored frame and a "Live map" tab). The tab is styled and
    // placed exactly as the "Live map" one (app-embed.tsx): a rounded-full
    // pill straddling the picture's top edge near its left corner, so it
    // hides little of the app's geocoder. The wrapper is a span (it sits in
    // remark's <p>) and takes the image's vertical margin, plus the half
    // pill above; lightbox.tsx finds the caption after the <p> through
    // [data-screenshot].
    //
    // decoding="auto": next/image defaults to decoding="async", and Chrome
    // paints an async-decoded image only once it is complete, so a 2 MB
    // screenshot stayed blank until the last byte (the lightbox's plain
    // <img> drew it progressively). The width and height remark-image
    // reads from the file reserve the box; a JPEG gets a muted background
    // while its first rows arrive (not a PNG, which may be transparent).
    img: ({ src, ...props }: any) => {
      const shot = typeof src === 'string' && src.includes('/screenshots/');
      const jpeg = typeof src === 'string' && /\.jpe?g$/i.test(src);
      return (
        <span data-screenshot="" className={`relative mb-6 block w-fit max-w-full ${shot ? 'mt-8' : 'mt-6'}`}>
          <DefaultImg
            decoding="auto"
            {...props}
            src={typeof src === 'string' && src.startsWith('/') && !src.startsWith('/docs/') ? `/docs${src}` : src}
            data-lightbox=""
            className={[props.className, 'cursor-zoom-in !my-0', jpeg ? 'bg-fd-muted' : ''].filter(Boolean).join(' ')}
          />
          {shot ? <span className="pointer-events-none absolute left-3 top-0 z-10 inline-flex -translate-y-1/2 items-center gap-1.5 rounded-full border border-fd-primary/40 bg-fd-background px-2.5 py-0.5 text-xs font-medium text-fd-foreground shadow-sm">
            <Camera className="size-3 text-fd-muted-foreground" aria-hidden />
            Screenshot
          </span> : null}
        </span>
      );
    },
    // <video> tags in MDX: the native controls, with preload="metadata"
    // unless the tag says otherwise. Chrome draws its full-screen button
    // once it has read the video's metadata, so the button is there from
    // page load rather than after a first play (as on the Blender 3D Tiles
    // guide's videos page).
    video: ({ className, preload, ...props }: any) => <video preload={preload ?? 'metadata'} {...props} className={`my-6 max-w-full ${className ?? ''}`} />,
    Mermaid,
    OpenInApp,
    AppEmbed,
    ExternalEmbed,
    SunEstimatorEmbed,
    ImageSwitch,
    LinkButtons,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
