'use client';

// Several pictures of the same place in one frame, one shown at a time, for MDX:
//
//   <ImageSwitch
//     caption="Grand Canyon, Esri World Imagery."
//     images={[
//       { label: 'Original', src: '/screenshots/x/a.jpg', alt: '...' },
//       { label: 'Light model', src: '/screenshots/x/b.jpg', alt: '...' },
//       { label: 'Corrected', src: '/screenshots/x/c.jpg', alt: '...' },
//     ]}
//   />
//
// The pictures are stacked in one box and only the chosen one is opaque, so
// switching does not move a pixel: the eye sees what changed. The buttons
// choose; a click on the picture or the left and right arrow keys step
// through. `start` is the index shown first (the last by default).
// Pictures are authored as /screenshots/... like markdown images; the docs'
// base path goes in here.
import { useState } from 'react';

export interface SwitchImage { label: string; src: string; alt: string }

const withBase = (src: string) => (src.startsWith('/') && !src.startsWith('/docs/') ? `/docs${src}` : src);

export function ImageSwitch({ images, caption, start, ratio = '1070 / 820' }: { images: SwitchImage[]; caption?: string; start?: number; ratio?: string }) {
  const [shown, setShown] = useState(Math.min(images.length - 1, Math.max(0, start ?? images.length - 1)));
  const step = (d: number) => setShown((i) => (i + d + images.length) % images.length);
  return (
    <figure className="not-prose my-6 min-w-0">
      <div
        role="group"
        aria-label="Choose the picture"
        className="mb-2 flex flex-wrap gap-1"
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
          else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
        }}
      >
        {images.map((im, i) => (
          <button
            key={im.label}
            type="button"
            aria-pressed={i === shown}
            onClick={() => setShown(i)}
            className={`cursor-pointer rounded-full border px-3 py-1 text-sm font-medium transition-colors ${i === shown ? 'border-fd-primary bg-fd-primary text-fd-primary-foreground' : 'border-fd-border bg-fd-background text-fd-muted-foreground hover:text-fd-foreground'}`}
          >
            {im.label}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={() => step(1)}
        title="Click for the next picture"
        className="relative block w-full cursor-pointer overflow-hidden rounded-lg border border-fd-border bg-fd-muted"
        style={{ aspectRatio: ratio }}
      >
        {images.map((im, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={im.label}
            src={withBase(im.src)}
            alt={im.alt}
            loading="lazy"
            decoding="async"
            aria-hidden={i !== shown}
            className={`absolute inset-0 h-full w-full object-cover ${i === shown ? 'opacity-100' : 'opacity-0'}`}
          />
        ))}
        <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-xs font-medium text-white">{images[shown].label}</span>
      </button>
      {caption ? <figcaption className="mt-2 text-sm italic text-fd-muted-foreground break-words">{caption}</figcaption> : null}
    </figure>
  );
}
