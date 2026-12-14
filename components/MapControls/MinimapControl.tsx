import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import Map, { useMap, useControl } from 'react-map-gl/maplibre';
import { Minimize2, Map as MapIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { MapRef, LngLatBoundsLike, ControlPosition } from 'react-map-gl/maplibre';
import type { Map as MapLibreMap, StyleSpecification, IControl, GeoJSONSource } from 'maplibre-gl';
import { useIsMobile } from '@/hooks/use-mobile'

import * as turf from '@turf/turf';

interface MinimapControlProps {
  parentMap?: MapLibreMap;
  position?: ControlPosition;
  mode?: 'static' | 'dynamic';
  width?: number;
  height?: number;
  zoomLevelOffset?: number;
  initBounds?: LngLatBoundsLike;
  style?: string | StyleSpecification;
  minimized?: boolean;
  onMinimizedChange?: (minimized: boolean) => void;

  footprintFillPaint?: {
    "fill-color"?: string;
    "fill-opacity"?: number;
    "fill-outline-color"?: string;
  };
  footprintLinePaint?: {
    "line-color"?: string;
    "line-width"?: number;
    "line-opacity"?: number;
    "line-dasharray"?: number[];
  };

  showFrustum?: boolean;
  frustumFillPaint?: {
    "fill-color"?: string;
    "fill-opacity"?: number;
  };
  frustumLinePaint?: {
    "line-color"?: string;
    "line-width"?: number;
    "line-opacity"?: number;
    "line-dasharray"?: number[];
  };

  interactive?: boolean;
  interactions?: {
    dragPan?: boolean;
    scrollZoom?: boolean;
    boxZoom?: boolean;
    dragRotate?: boolean;
    keyboard?: boolean;
    doubleClickZoom?: boolean;
    touchZoomRotate?: boolean;
  };
}

// Exported so TerrainViewer.tsx can render the minimap as a plain floating
// div positioned relative to the whole viewport (see its own
// FloatingMinimap-style usage) instead of via the useControl/createPortal
// mount below, which pins it to whichever single <Map> instance it's
// declared inside — that map's own corner container, not the viewport's,
// meaning in a 2-row grid it always sat at the middle-left seam (view A's
// own bottom-left) rather than the true viewport bottom, regardless of the
// historical timeline panel actually docked there. This component has
// always been fully self-contained style-wise (explicit width/height,
// pointer/interaction handling, its own minimize button) — nothing here
// actually depends on the maplibregl-ctrl container this used to always
// render inside, only on the explicit `parentMap` prop for the live
// viewport-tracking data.
export function MinimapInternal({
  parentMap: externalParentMap,
  mode = 'dynamic',
  width = 200,
  height = 150,
  zoomLevelOffset = -3,
  minimized = false,
  onMinimizedChange,
  initBounds,
  style,
  footprintFillPaint = {
    'fill-color': '#000',
    'fill-opacity': 0.05,
  },
  footprintLinePaint = {
    'line-color': '#000',
    'line-width': 1,
    'line-opacity': 0.3,
  },
  showFrustum = true,
  frustumFillPaint = {
    'fill-color': '#3b82f6',
    'fill-opacity': 0.1,
  },
  frustumLinePaint = {
    'line-color': '#3b82f6',
    'line-width': 2,
  },
  interactive = false,
  interactions = {}, 
  position = 'bottom-right',
}: MinimapControlProps) {
  const { current: internalParentMap } = useMap();
  const parentMap = externalParentMap || internalParentMap;
  const isMobile = useIsMobile()
  
  const setMinimized = (v: boolean) => onMinimizedChange?.(v);
  // const minimized = minimizedProp;

  const [footprintData, setFootprintData] = useState<GeoJSON.Feature | null>(null);
  const [frustumData, setFrustumData] = useState<GeoJSON.Feature | null>(null);
  const [viewState, setViewState] = useState({
    longitude: 0,
    latitude: 0,
    zoom: 0,
    pitch: 0,
    bearing: 0
  });
  
  const minimapRef = useRef<MapRef>(null);
  const mapInstanceRef = useRef<MapLibreMap | null>(null);

  // Memoize base style to prevent recreation
  const baseStyle = useMemo(() => {
    if (typeof style === 'string') {
      return style;
    }
    const fallbackStyle: StyleSpecification = {
      version: 8,
      sources: {
        'basemap': {
          type: 'raster',
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false'],
          tileSize: 256
        }
      },
      layers: [
        {
          id: 'basemap-layer',
          type: 'raster',
          source: 'basemap'
        }
      ]
    };
    return style || fallbackStyle;
    // Only create once: a new style object would make the minimap reload it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateGeometries = useCallback(() => {
    if (!parentMap) return;

    // Calculate footprint (bounding box)
    try {
      const bounds = parentMap.getBounds();
      if (bounds) {
        const footprintCoords = [
          [bounds.getWest(), bounds.getSouth()],
          [bounds.getEast(), bounds.getSouth()],
          [bounds.getEast(), bounds.getNorth()],
          [bounds.getWest(), bounds.getNorth()],
          [bounds.getWest(), bounds.getSouth()]
        ];

        const newFootprint: GeoJSON.Feature = {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Polygon', coordinates: [footprintCoords] }
        };

        setFootprintData(newFootprint);
      }
    } catch (e) {
      console.error('🗺️ Minimap: Error calculating footprint', e);
    }

    // Calculate frustum (perspective-correct trapezoid)
    // if (showFrustum) {
    //   try {
    //     const canvas = parentMap.getCanvas();
        
    //     // Get CSS pixel dimensions (what unproject expects)
    //     const containerWidth = canvas.clientWidth;
    //     const containerHeight = canvas.clientHeight;

    //     // Sample the four corners in CSS pixels
    //     const corners = [
    //       [0, containerHeight],              // Bottom-left
    //       [containerWidth, containerHeight], // Bottom-right  
    //       [containerWidth, 0],               // Top-right
    //       [0, 0]                             // Top-left
    //     ];

    //     const unprojectedCorners = corners.map(([x, y]) => parentMap.unproject([x, y]));

    //     // Check if all corners are valid (not above horizon)
    //     const allValid = unprojectedCorners.every(p => 
    //       p && isFinite(p.lng) && isFinite(p.lat) &&
    //       Math.abs(p.lng) <= 180 && Math.abs(p.lat) <= 90
    //     );

    //     if (allValid) {
    //       const frustumCoords = unprojectedCorners.map(p => [p.lng, p.lat]);
    //       frustumCoords.push(frustumCoords[0]); // Close the polygon

    //       const newFrustum: GeoJSON.Feature = {
    //         type: 'Feature',
    //         properties: {},
    //         geometry: { type: 'Polygon', coordinates: [frustumCoords] }
    //       };

    //       setFrustumData(newFrustum);
    //     } else {
    //       // At very high pitch, some corners might be above horizon
    //       setFrustumData(null);
    //     }
    //   } catch (e) {
    //     console.error('🗺️ Minimap: Error calculating frustum', e);
    //     setFrustumData(null);
    //   }
    // }

    // Simple validation using Turf.js
    function isValidPolygon(coords: number[][]): boolean {
      if (coords.length < 4) {
        console.warn('Polygon has too few points:', coords.length);
        return false;
      }
      
      try {
        const poly = turf.polygon([coords]);
        const kinks = turf.kinks(poly);
        if (kinks.features.length > 0) {
          console.warn('Polygon has', kinks.features.length, 'self-intersections');
          return false;
        }
        console.log('Polygon is valid');
        return true;
      } catch (e) {
        console.error('Polygon validation error:', e);
        return false;
      }
    }

    // Updated frustum calculation with detailed logging
    if (showFrustum) {
      try {
        const canvas = parentMap.getCanvas();
        const containerWidth = canvas.clientWidth;
        const containerHeight = canvas.clientHeight;
        const aspectRatio = containerWidth / containerHeight;

        console.log('🗺️ Calculating frustum, canvas:', { containerWidth, containerHeight, aspectRatio });

        const corners = [
          [0, containerHeight],              // Bottom-left
          [containerWidth, containerHeight], // Bottom-right  
          [containerWidth, 0],               // Top-right
          [0, 0]                             // Top-left
        ];

        const unprojectedCorners = corners.map(([x, y]) => parentMap.unproject([x, y]));
        
        console.log('📍 Unprojected corners:', unprojectedCorners);

        const allValid = unprojectedCorners.every(p => 
          p && isFinite(p.lng) && isFinite(p.lat) &&
          Math.abs(p.lng) <= 180 && Math.abs(p.lat) <= 85.051129
        );

        console.log('✅ All corners valid?', allValid);

        if (allValid) {
      const frustumCoords = unprojectedCorners.map(p => [p.lng, p.lat]);
      frustumCoords.push(frustumCoords[0]);

      if (isValidPolygon(frustumCoords)) {
        console.log('✨ Using normal frustum trapezoid');
        
        const frustumPolygon = turf.polygon([frustumCoords]);
          setFrustumData(frustumPolygon as GeoJSON.Feature);

      } else {
        console.warn('Invalid polygon, keeping previous frustum');
        // Don't update - preserves last good frustum
      }
    } 
      } catch (e) {
        console.error('Minimap frustum calculation error:', e);
        setFrustumData(null);
      }
    }

  }, [parentMap, showFrustum]);

  // Handle parent map movement
  useEffect(() => {
    if (!parentMap) return;

    const onMove = () => {
      const center = parentMap.getCenter();
      const zoom = parentMap.getZoom();
      
      if (mode === 'dynamic') {
        setViewState({
          longitude: center.lng,
          latitude: center.lat,
          zoom: zoom + zoomLevelOffset,
          pitch: 0,
          bearing: 0
        });
      }

      updateGeometries();
    };

    parentMap.on('move', onMove);
    
    // Initial update
    onMove();

    return () => {
      parentMap.off('move', onMove);
    };
  }, [parentMap, mode, zoomLevelOffset, updateGeometries]);

  // Static mode: initial bounds + update geometries when map loads
  useEffect(() => {
    if (mode === 'static' && minimapRef.current) {
      const miniMap = minimapRef.current.getMap();
      
      const onLoad = () => {
        if (initBounds) {
          miniMap.fitBounds(initBounds, { animate: false, padding: 10 });
        }
        // Trigger initial geometry calculation for static mode
        updateGeometries();
      };

      if (miniMap.loaded()) {
        onLoad();
      } else {
        miniMap.once('load', onLoad);
      }
    }
  }, [mode, initBounds, updateGeometries]);

  // Update sources when data changes
  useEffect(() => {
    if (!mapInstanceRef.current || !mapInstanceRef.current.loaded()) return;

    const map = mapInstanceRef.current;

    try {
      // Update footprint source
      if (map.getSource('footprint-source')) {
        const source = map.getSource<GeoJSONSource>('footprint-source')!;
        if (footprintData) {
          source.setData(footprintData);
        }
      } else if (footprintData) {
        map.addSource('footprint-source', {
          type: 'geojson',
          data: footprintData
        });
        
        map.addLayer({
          id: 'footprint-fill',
          type: 'fill',
          source: 'footprint-source',
          paint: footprintFillPaint
        });
        
        map.addLayer({
          id: 'footprint-line',
          type: 'line',
          source: 'footprint-source',
          paint: footprintLinePaint
        });
      }

      // Update frustum source
      if (showFrustum) {
        if (map.getSource('frustum-source')) {
          const source = map.getSource<GeoJSONSource>('frustum-source')!;
          if (frustumData) {
            source.setData(frustumData);
          }
        } else if (frustumData) {
          map.addSource('frustum-source', {
            type: 'geojson',
            data: frustumData
          });
          
          map.addLayer({
            id: 'frustum-fill',
            type: 'fill',
            source: 'frustum-source',
            paint: frustumFillPaint
          });
          
          map.addLayer({
            id: 'frustum-line',
            type: 'line',
            source: 'frustum-source',
            paint: frustumLinePaint
          });
        }
      }
    } catch (e) {
      console.error('Error updating minimap sources:', e);
    }
  }, [footprintData, frustumData, showFrustum, footprintFillPaint, footprintLinePaint, frustumFillPaint, frustumLinePaint]);

  // The container animates between 40x40 (minimized) and full width/height over the
  // `transition-all duration-300` CSS below. MapLibre only resizes its WebGL canvas in
  // response to its own container's box changing, and a CSS *transition* doesn't reliably
  // trigger that the way a plain layout change does — so without an explicit resize() the
  // map can appear to hang with a stale (often blank/cropped) render until something
  // unrelated forces a repaint (e.g. panning the main map). Nudge it once the transition
  // has settled.
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return
    const timer = setTimeout(() => map.resize(), 320)
    return () => clearTimeout(timer)
  }, [minimized]);

  // Minimized, its imagery layer is hidden, so it loads no tiles while the
  // map moves under a 40 px button (the map and its WebGL context stay
  // warm; only the tiles of the place it opens at are fetched on expand).
  const [minimapLoaded, setMinimapLoaded] = useState(false)
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !minimapLoaded || !map.getLayer('basemap-layer')) return
    map.setLayoutProperty('basemap-layer', 'visibility', minimized ? 'none' : 'visible')
  }, [minimized, minimapLoaded]);

  const containerStyle = minimized ? {
    width: '40px',
    height: '40px'
  } : {
    width: `${width}px`,
    height: `${height}px`
  };

  const interactionProps = useMemo(() => {
    if (!interactive) {
      return {
        dragPan: false,
        scrollZoom: false,
        boxZoom: false,
        dragRotate: false,
        keyboard: false,
        doubleClickZoom: false,
        touchZoomRotate: false,
      };
    }
    return {
      dragPan: interactions.dragPan ?? true,
      scrollZoom: interactions.scrollZoom ?? true,
      boxZoom: interactions.boxZoom ?? true,
      dragRotate: interactions.dragRotate ?? false,
      keyboard: interactions.keyboard ?? true,
      doubleClickZoom: interactions.doubleClickZoom ?? true,
      touchZoomRotate: interactions.touchZoomRotate ?? true,
    };
  }, [interactive, interactions]);

  const getButtonPositionClasses = (position: string) => {
    const positions = position.split("-");
    const vertical = positions[0] as "top" | "bottom";
    const horizontal = positions[1] as "left" | "right";
    
    const verticalClass = vertical === "top" ? "top-1" : "bottom-1";
    const horizontalClass = horizontal === "left" ? "left-1" : "right-1";
    
    return `${verticalClass} ${horizontalClass}`;
  };

  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-md border bg-background shadow-lg transition-all duration-300 ease-in-out group"
      )}
      style={containerStyle}
    >
      {/* The minimap's own maplibre <Map> is always mounted, even while minimized — it used
          to only mount once `!minimized`, which meant clicking to expand it triggered a cold
          start (WebGL context creation + first tile fetch) right at that moment, with the
          visible delay landing exactly when the user is looking at it. Keeping it mounted
          (just visually covered by the minimize button) lets it establish its WebGL context
          and start loading tiles in the background from page load, so expanding it just
          reveals a map that's already warm or fully loaded. */}
      <div className="relative h-full w-full group/minimap">
        <Map
          ref={minimapRef}
          {...viewState}
          mapStyle={baseStyle}
          attributionControl={false}
          {...interactionProps}
          onLoad={(e) => {
            mapInstanceRef.current = e.target;
            setMinimapLoaded(true);
          }}
          onMove={evt => {
            if (mode === 'static' && interactive) {
              setViewState(evt.viewState);
            }
          }}
        />

        {minimized ? (
          <Button
            variant="ghost"
            size="icon"
            // variant="ghost" is transparent by default — needed an opaque bg to fully cover
            // the live map underneath (otherwise it bled through visually), and an explicit
            // z-index since it sits after the map in paint order but pointer targeting was
            // still landing on the map's own canvas without it.
            className="absolute inset-0 z-10 h-full w-full rounded-none bg-background hover:bg-accent hover:text-accent-foreground hover:cursor-pointer"
            onClick={() => setMinimized(false)}
            // A button, not part of the picture the MCP server takes (mcp/tools.mjs).
            data-picture-hide="minimap"
          >
            <MapIcon className="h-4 w-4" />
          </Button>
        ) : (
          <div className="minimap-ui">
            <Button
              className={cn(
                // "absolute h-7 w-7 rounded-sm opacity-10 group-hover/minimap:opacity-100 transition-opacity z-50 shadow-md border bg-background/90 hover:bg-background/90 hover:opacity-100 hover:cursor-pointer",
                "absolute h-7 w-7 rounded-sm transition-opacity z-50 shadow-md border bg-background/90 hover:bg-background/90 hover:cursor-pointer",
                // Desktop: hide until hover. Mobile: always fully visible.
                isMobile
                  ? "opacity-100"
                  : "opacity-10 group-hover/minimap:opacity-100 hover:opacity-100",
                getButtonPositionClasses(position)
              )}
              onClick={(e) => {
                e.stopPropagation();
                setMinimized(true);
              }}
              variant="ghost"
            >
              <Minimize2 className="h-4 w-4 text-foreground" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

class MinimapControlImpl implements IControl {
  private _container: HTMLDivElement | null = null;
  private _onAdd: (container: HTMLDivElement) => void;
  private _onRemove: () => void;

  constructor(onAdd: (container: HTMLDivElement) => void, onRemove: () => void) {
    this._onAdd = onAdd;
    this._onRemove = onRemove;
  }

  onAdd(_map: MapLibreMap) {
    this._container = document.createElement('div');
    this._container.className = 'maplibregl-ctrl !border-none !bg-transparent !shadow-none';
    this._onAdd(this._container);
    return this._container;
  }

  onRemove() {
    this._onRemove();
    if (this._container && this._container.parentNode) {
      this._container.parentNode.removeChild(this._container);
    }
    this._container = null;
  }
}

export function MinimapControl(props: MinimapControlProps) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const { position = 'bottom-right' } = props;

  const controlCreator = useCallback(() => new MinimapControlImpl(
    (div) => setContainer(div),
    () => setContainer(null)
  ), []);

  useControl(controlCreator, { position });

  if (!container) return null;

  return createPortal(<MinimapInternal {...props} />, container);
}