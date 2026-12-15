'use client';

// The standalone sun position calculator (public/sun-position-estimator.html
// of the app) live in a docs page, for MDX:
//
//   <SunEstimatorEmbed />
//
// One source of truth: the page itself in an iframe with `?embed=1`, which
// hides its header and introduction. Root-relative like AppEmbed's href, so
// it is the same file on both hosts and behind the app's dev server (opened
// straight on the docs' own port, /sun-position-estimator.html is not there).
// The two pages talk with postMessage: the calculator says "ready" and its
// height (so there is no inner scrollbar), this side answers with the theme,
// now and on every switch.
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const PAGE = '/sun-position-estimator.html';

export function SunEstimatorEmbed() {
  const frame = useRef<HTMLIFrameElement>(null);
  // Close to the height in the docs' text column, until the page gives its own.
  const [height, setHeight] = useState(5950);

  useEffect(() => {
    const root = document.documentElement;
    const sendTheme = () =>
      frame.current?.contentWindow?.postMessage(
        { type: 'sun-estimator:theme', theme: root.classList.contains('dark') ? 'dark' : 'light' },
        window.location.origin,
      );
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      if (e.data?.type === 'sun-estimator:ready') sendTheme();
      else if (e.data?.type === 'sun-estimator:size' && e.data.height > 0) setHeight(e.data.height);
    };
    window.addEventListener('message', onMessage);
    const themeSwitch = new MutationObserver(sendTheme);
    themeSwitch.observe(root, { attributes: true, attributeFilter: ['class'] });
    // The iframe may have loaded before this ran: the theme message also
    // makes it send its height again.
    sendTheme();
    return () => {
      window.removeEventListener('message', onMessage);
      themeSwitch.disconnect();
    };
  }, []);

  return (
    <figure className="not-prose my-6">
      <iframe
        ref={frame}
        src={`${PAGE}?embed=1`}
        title="Sun position calculator: locations, analemma, Earth diagram and shadow solver"
        loading="lazy"
        style={{ height }}
        className="block w-full border-0"
      />
      <figcaption className="mt-3 text-sm text-fd-muted-foreground">
        <a className="font-medium text-fd-foreground underline underline-offset-4" href={PAGE} target="_blank" rel="noopener">
          Open the calculator on its own page
          <ArrowUpRight className="ms-0.5 inline size-3.5 opacity-70" />
        </a>
      </figcaption>
    </figure>
  );
}
