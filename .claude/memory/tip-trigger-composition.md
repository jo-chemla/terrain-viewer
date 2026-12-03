---
name: tip-trigger-composition
description: Tip (components/ui/tooltip.tsx) passes props and ref on to its element, so a Base UI trigger can render a Tip; and flex-wrap overflow headers need padding-free lines
type: project
---

`Tip` wraps one element through Base UI's `render`. Until 2026-12-02 it dropped any prop given to the Tip itself, so `<PopoverTrigger render={<Tip …><Button/></Tip>} />` lost the popover's onClick, ref and aria props: the vector overlays' "Style, legend and credit" popover never opened. Tip now spreads extra props and the ref onto its TooltipTrigger, so both nestings work (`<Tip><XTrigger render={<Button/>}/></Tip>` and `<XTrigger render={<Tip><Button/></Tip>}/>`). A custom component used as a trigger's `render` must still forward its props and ref (TooltipIconButton only forwards `onClick`).

**Why:** a component that swallows the props a Base UI trigger injects breaks the trigger silently: no error, the click does nothing.

**How to apply:** when wrapping a trigger in a tooltip, prefer `<Tip>` outside; check the popover or dialog still opens (aria-expanded flips) in the agent browser.

Related pattern, the historical timeline header (Sources select, Catalogs button): items that must disappear rather than clip sit in a `flex-wrap` box of fixed height with `overflow-hidden` and no vertical padding, every line exactly the inner height (`h-6` inside a 26 px bordered box). With vertical padding, a wrapped line peeks through the padding (overflow clips at the padding box): that was the clipped chevron at narrow widths.

## A Tip on an element that gets focus back eats Escape (2026-12-03)

A `Tip` opens on focus too. When a dialog closes, Base UI returns focus to the element that opened it (or the next dialog's first button gets focus on opening): the tip popped up then, sat over the page (the coverage list's "Click to enlarge", reported as overflowing), and the next Escape closed the tip instead of the dialog underneath. `Tip hoverOnly` cancels a `trigger-focus` open (`onOpenChange` details `.cancel()`); the element's `aria-label` must then carry what the tip says. Used on the coverage thumbnails (`ThumbPreview`) and the coverage modal's Enlarge button.
