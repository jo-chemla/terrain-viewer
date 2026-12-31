import * as React from "react"
import { createPortal } from "react-dom"
import { useControl, type ControlPosition } from "react-map-gl/maplibre"
import type { IControl } from "maplibre-gl"
import { ExternalLink } from "lucide-react"

/** Whether the app runs inside an iframe (a docs page, a site embedding it).
 *  A cross-origin parent that refuses the comparison counts as one. */
export const isInIframe = (() => {
  try {
    return typeof window !== "undefined" && window.self !== window.top
  } catch {
    return true
  }
})()

// Only in an iframe (an embed): a map control under the fullscreen button
// that opens the app's current state (window.location.href, which nuqs keeps
// in step with every setting) in a new tab, with noopener. A plain control
// group like the library's, the lucide icon portaled into it as the themed
// controls do.
class OpenInNewTabCtrl implements IControl {
  container: HTMLElement | undefined
  onIcon: (el: HTMLElement | undefined) => void
  constructor(onIcon: (el: HTMLElement | undefined) => void) {
    this.onIcon = onIcon
  }
  onAdd() {
    const container = document.createElement("div")
    container.className = "maplibregl-ctrl maplibregl-ctrl-group"
    // A real link, not a button calling window.open: a middle click, a long
    // press on a phone ("Open in new tab", "Copy link address") and the
    // browser's own link menu work. Its address is the page's, which changes
    // as the map moves: written again each time the pointer or the keyboard
    // comes to it, before the browser reads it. Sized as the library sizes a
    // control's button (29 x 29); its hover and colour are in src/index.css.
    const button = document.createElement("a")
    button.className = "maplibregl-ctrl-open-in-new-tab"
    button.target = "_blank"
    button.rel = "noopener noreferrer"
    button.title = "Open in a new tab"
    button.setAttribute("aria-label", "Open in a new tab")
    Object.assign(button.style, { display: "block", width: "29px", height: "29px", cursor: "pointer", borderRadius: "inherit" })
    const sync = () => { button.href = window.location.href }
    sync()
    for (const type of ["pointerdown", "pointerenter", "focus", "contextmenu", "click", "auxclick"]) button.addEventListener(type, sync)
    const icon = document.createElement("span")
    icon.className = "maplibregl-ctrl-icon"
    icon.setAttribute("aria-hidden", "true")
    icon.style.display = "flex"
    icon.style.width = "100%"
    icon.style.height = "100%"
    icon.style.alignItems = "center"
    icon.style.justifyContent = "center"
    button.appendChild(icon)
    container.appendChild(button)
    this.container = container
    this.onIcon(icon)
    return container
  }
  onRemove() {
    this.container?.remove()
    this.container = undefined
    this.onIcon(undefined)
  }
}

export default function OpenInNewTabControl({ position }: { position?: ControlPosition }) {
  const [iconEl, setIconEl] = React.useState<HTMLElement>()
  useControl<OpenInNewTabCtrl>(() => new OpenInNewTabCtrl(setIconEl), { position })
  return iconEl ? createPortal(<ExternalLink size={15} />, iconEl) : null
}
