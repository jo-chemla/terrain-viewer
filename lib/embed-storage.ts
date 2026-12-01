import { createJSONStorage } from "jotai/utils"

// Inside an iframe (a docs page or a site embedding the app) settings that a
// URL field mirrors (sidebarCollapsed, colorizeMapBorders) live in memory
// only: the iframe shares localStorage with the app on the same host, so an
// embed saying colorizeMapBorders=false would otherwise change the reader's
// own app tabs.
const inIframe = (() => {
  try {
    return typeof window !== "undefined" && window.self !== window.top
  } catch {
    return true
  }
})()

const memory = new Map<string, string>()
const memoryStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
}

export function embedSafeStorage<T>() {
  return createJSONStorage<T>(() => (inIframe ? memoryStorage : localStorage))
}
