'use client';
import { useEffect } from "react";

// Opens the folded <details> blocks around the target of a #hash link, on
// arrival and on every in-page link, then scrolls to it: a page that folds
// its tables and notes in <details> (Upstream requests) keeps its anchors
// working. Browsers that auto-expand details on fragment navigation do the
// same already; this covers the others and links clicked inside the page.
export function OpenDetailsOnHash() {
  useEffect(() => {
    const reveal = () => {
      const id = decodeURIComponent(location.hash.slice(1));
      const target = id ? document.getElementById(id) : null;
      if (!target) return;
      let opened = false;
      for (let d = target.closest("details"); d; d = d.parentElement?.closest("details") ?? null) {
        if (!d.open) { d.open = true; opened = true; }
      }
      if (opened) requestAnimationFrame(() => target.scrollIntoView());
    };
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element).closest?.('a[href^="#"]')) setTimeout(reveal, 0);
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    document.addEventListener("click", onClick);
    return () => { window.removeEventListener("hashchange", reveal); document.removeEventListener("click", onClick); };
  }, []);
  return null;
}
