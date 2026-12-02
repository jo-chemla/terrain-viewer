"use client";

// The demo videos, served from the demo-takes GitHub release (an MP4 is 30 to
// 100 MB, too heavy for the docs deploy): the narrated cut first, then the raw
// takes it was cut from. One entry per take family and one per cut.
// A video is a plain <video controls preload="metadata"> behind its poster:
// the browser reads only the file's index (a byte range; the release host
// accepts them) until play, and having read it, Chrome draws its full-screen
// button from page load (it hid it until the metadata was in, so a player
// mounted only on a first click had none before playing). The release keeps
// only the current cut and takes; a superseded recording is deleted when a
// new one lands. Keep the MP4s faststart (index first: ffmpeg -c copy
// -movflags +faststart), or the metadata read is a second range at the end.
//
// The posters are frames of the videos, written by video/scripts/posters.sh
// into docs/public/screenshots/videos/.

const RELEASE = "https://github.com/Iconem/terrain-viewer/releases/download/demo-takes/";
const TAKES = "https://github.com/Iconem/terrain-viewer/tree/main/video/takes/";

type Video = {
  id: string;
  file: string;
  title: string;
  seconds: number;
  recorded: string;
  about: string;
  scripts?: string;
  cut?: string;
};

export const CUT: Video = {
  id: "demo-v5",
  file: "terrain-viewer-demo-v5-2026-10-14.mp4",
  title: "Terrain Viewer, the demo",
  seconds: 145,
  recorded: "2026-10-14",
  about: "The two takes below with title cards and a narrator's subtitles: slope and hypsometric tint over Mont Blanc, then the historical imagery of the Champ de Mars on a timeline, in a grid, matched and blended.",
  cut: "https://github.com/Iconem/terrain-viewer/blob/main/video/src/Demo5.tsx",
};

export const RAW: Video[] = [
  {
    id: "basic-modes-v8",
    file: "basic-modes-v8-2026-10-14.mp4",
    title: "Basic modes over Mont Blanc",
    seconds: 51,
    recorded: "2026-10-14",
    about: "Hillshade, then slope with its range narrowed to 60 degrees, the hypsometric tint with another ramp and its bounds pulled in, then fitted to the view, a zoom, and the picker of visualization modes.",
    scripts: "basic-modes-v8",
  },
  {
    id: "historical-grid-v5",
    file: "historical-grid-v5-2026-10-14.mp4",
    title: "Historical imagery of the Champ de Mars",
    seconds: 84,
    recorded: "2026-10-14",
    about: "Esri Wayback 2024 with a pan; the overlay swipe against Bing; three more dates from the timeline; six dated views in a grid, two of them re-dated by their handles, sorted by date; Match Colors on and off; the Difference blend, its divider swept to the edge.",
    scripts: "historical-grid-v5",
  },
  {
    id: "coastline-draw-v1",
    file: "coastline-draw-v1-2026-10-15.mp4",
    title: "A coastline before and after, traced",
    seconds: 94,
    recorded: "2026-10-15",
    about: "Historical Satellite on the Sharjah coast at Al Hamriyah: Google Earth 2013 zoomed onto a beach, Bing 2022 in the overlay with Match Colors and the Difference blend, then the 2013 shoreline traced as a line with the Drawing tool, the views swapped and the 2022 shoreline traced in a second layer, so the eroded strip reads at a glance. The first take played from a JSON by scripts/take.mjs.",
    scripts: "coastline-draw-v1",
  },
];

const linkClass = "font-medium underline underline-offset-4 decoration-fd-primary/40 hover:decoration-fd-primary";
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

function Player({ v }: { v: Video }) {
  // Absolute with the /docs basePath by hand (a plain <img src> never gets it from Next): the player is on the home page too, where a page-relative path would miss.
  const poster = `/docs/screenshots/videos/${v.id}.jpg`;
  return (
    <div className="not-prose my-4">
      <div className="relative aspect-video overflow-hidden rounded-lg border bg-black">
        <video className="h-full w-full" src={RELEASE + v.file} poster={poster} controls playsInline preload="metadata" aria-label={v.title} />
      </div>
      <p className="mt-2 text-sm text-fd-muted-foreground">
        {v.title} · {mmss(v.seconds)} · 1920 × 1080, 30 fps · recorded {v.recorded} ·{" "}
        <a className={linkClass} href={RELEASE + v.file}>download</a>
        {v.scripts && (
          <>
            {" "}· <a className={linkClass} href={TAKES + v.scripts}>scripts</a>
          </>
        )}
        {v.cut && (
          <>
            {" "}· <a className={linkClass} href={v.cut}>the cut</a>
          </>
        )}
      </p>
    </div>
  );
}

export function DemoCut() {
  return <Player v={CUT} />;
}

export function DemoTakes() {
  return (
    <div>
      {RAW.map((v) => (
        <div key={v.id} className="my-8">
          <h3 className="mb-1 text-lg font-semibold">{v.title}</h3>
          <p className="my-0 text-sm text-fd-muted-foreground">{v.about}</p>
          <Player v={v} />
        </div>
      ))}
    </div>
  );
}
