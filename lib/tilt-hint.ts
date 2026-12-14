// The toast a right-drag (or ctrl-drag) raises on a 2D map, where tilting
// does nothing (TerrainViewer.tsx's view-mode effect). Its way out depends
// on the app mode: Historical is held in 2D (TerrainControlPanel.tsx's
// enforcement effect sets viewMode back to "2d" at once), so "Switch to 3D"
// alone could never work there; the action leaves for the Terrain mode and
// 3D in one step. Pure, for lib/tilt-hint.test.ts.

export interface TiltHint {
  title: string
  body: string
  label: string
  /** The state the action writes. */
  updates: { viewMode: "3d"; appMode?: "terrain" }
}

export function tiltHint(isHistoricalMode: boolean): TiltHint {
  if (isHistoricalMode) return {
    title: "Historical mode is 2D only",
    body: "Tilt and rotation need 3D, which only the Terrain mode has.",
    label: "Switch to Terrain in 3D",
    updates: { appMode: "terrain", viewMode: "3d" },
  }
  return {
    title: "2D mode: the view is locked top-down",
    body: "Tilt and rotation need 3D (or globe) mode.",
    label: "Switch to 3D",
    updates: { viewMode: "3d" },
  }
}
