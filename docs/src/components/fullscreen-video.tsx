"use client";

// A <video> with a full-screen button of its own, top right. Chrome's native
// controls show their full-screen button only once the video's metadata
// (its dimensions) is read: until then they draw play, the time and the
// volume, nothing else. An MP4 whose index (moov) sits at the end of the
// file, like hillshade-direction.mp4, or a large file on a slow link, leaves
// the controls without it for a long while, and a narrow player moves it
// into the overflow menu. This button is there from the first frame.
// Used for MDX <video> tags (mdx.tsx) and the demo player (demo-videos.tsx).
import { useEffect, useRef, useState } from "react";
import type React from "react";
import { Maximize } from "lucide-react";

type WebkitVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

export function FullscreenVideo({ wrapperClassName, ...props }: React.VideoHTMLAttributes<HTMLVideoElement> & { wrapperClassName?: string }) {
  const ref = useRef<WebkitVideo>(null);
  const [can, setCan] = useState(false);
  useEffect(() => {
    // iOS Safari has no element full screen, only the video's own.
    setCan(!!document.fullscreenEnabled || !!ref.current?.webkitEnterFullscreen);
  }, []);
  const enter = () => {
    const v = ref.current;
    if (!v) return;
    if (document.fullscreenEnabled && v.requestFullscreen) void v.requestFullscreen().catch(() => {});
    else v.webkitEnterFullscreen?.();
  };
  return (
    <span className={`group relative block ${wrapperClassName ?? ""}`}>
      <video ref={ref} {...props} />
      {can ? (
        <button
          type="button"
          onClick={enter}
          className="absolute right-2 top-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-md bg-black/55 text-white opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 group-hover:opacity-100"
          aria-label="Full screen"
          title="Full screen"
        >
          <Maximize className="size-4" aria-hidden />
        </button>
      ) : null}
    </span>
  );
}
