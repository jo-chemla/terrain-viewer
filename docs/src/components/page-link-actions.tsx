"use client";

// "Copy link" and "Share" beside the page actions. The installed app (a PWA
// in standalone display) opens a docs page without an address bar, so the
// page has to hand out its own address. It is the address the browser is at:
// with the /docs base path, and with the heading anchor when the reader
// followed or clicked one (read at click time, a hash changes without a
// render). Share shows only where the browser has navigator.share (phones,
// Safari, Edge): it opens the system's share sheet.
import { useEffect, useState } from "react";
import { Check, Link as LinkIcon, Share2 } from "lucide-react";
import { buttonVariants } from "fumadocs-ui/components/ui/button";
import { cn } from "@/lib/cn";

const BUTTON = cn(buttonVariants({ variant: "secondary", size: "sm", className: "gap-2 [&_svg]:size-3.5 [&_svg]:text-fd-muted-foreground" }));

/** The page's address as the reader has it: origin, base path, path, heading anchor. */
export function pageLink(location: Pick<Location, "origin" | "pathname" | "hash">): string {
  return `${location.origin}${location.pathname}${location.hash}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No clipboard API on a plain http address other than localhost (a phone
    // on the dev server's LAN address): the old way still works there.
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

export function PageLinkActions() {
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);
  // After mount: the server-rendered page cannot know the browser.
  useEffect(() => { setCanShare(typeof navigator.share === "function"); }, []);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);

  return (
    <>
      <button
        type="button"
        className={BUTTON}
        title="Copy this page's address"
        data-page-action="copy-link"
        onClick={async () => { if (await copyText(pageLink(window.location))) setCopied(true); }}
      >
        {copied ? <Check /> : <LinkIcon />} {copied ? "Copied" : "Copy link"}
      </button>
      {canShare && (
        <button
          type="button"
          className={BUTTON}
          title="Share this page"
          data-page-action="share"
          onClick={() => {
            // A cancelled share sheet rejects with AbortError: nothing to say.
            navigator.share({ title: document.title, url: pageLink(window.location) }).catch(() => {});
          }}
        >
          <Share2 /> Share
        </button>
      )}
    </>
  );
}
