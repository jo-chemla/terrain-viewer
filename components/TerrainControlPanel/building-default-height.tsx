// The height of a building that states neither a height nor floors
// (buildingDefaultHeightAtom, local): one setting read by the vector
// overlays in 3D, the building shadows and the Landmarks walls, shown in
// each of their panels.
import type React from "react"
import { useAtom } from "jotai"
import { buildingDefaultHeightAtom } from "@/lib/settings-atoms"
import { DEFAULT_HEIGHT_MAX_M } from "@/lib/vector-sources"
import { Tip } from "@/components/ui/tooltip"
import { SliderControl } from "./controls-components"

export const BuildingDefaultHeightSlider: React.FC<{ sliderId: string }> = ({ sliderId }) => {
  const [metres, setMetres] = useAtom(buildingDefaultHeightAtom)
  return (
    <Tip content="Height given to a building that states neither a height nor floors (Overture outside North America: most of them). 0 hides those buildings and their shadows. Shared by the 3D vector overlays, the building shadows and the Landmarks buildings. OpenFreeMap's OSM tiles already give every building a height (5 m when OSM has none), so it changes nothing there.">
      <div className="min-w-0">
        <SliderControl label={metres > 0 ? "Height when unknown" : "Height when unknown: hidden"} value={metres} onChange={setMetres} min={0} max={DEFAULT_HEIGHT_MAX_M} step={1} suffix=" m" sliderId={sliderId} />
      </div>
    </Tip>
  )
}
