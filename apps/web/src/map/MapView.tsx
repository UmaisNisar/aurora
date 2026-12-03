import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { AttributionControl, GeoJSONSource, LngLatBounds, Map as MapLibreMap, Marker, setWorkerUrl, type PaddingOptions } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LatLon, RecState } from '@aurora/core';
import { CANDIDATE_MIN_ZOOM, isMuted, type Bounds, type Candidate } from '../candidates/candidates.ts';
import { REC_STATE_META } from '../lib/states.ts';
import { circleRing } from './geo.ts';
import styleUrl from './style.json?url';
import './map.css';

setWorkerUrl(workerUrl);

export interface MapSite {
  id: string;
  name: string;
  lat: number;
  lon: number;
  state: RecState;
  /** Screen-reader label: name, state, chance with "experimental", window. */
  spoken: string;
  /** Visible label for the best site (name and chance with "Experimental"); null = none. */
  label: string | null;
  /** Visible access warning next to the marker ("Closed at night", "Permit needed"); null = none. */
  flag?: string | null;
  /** Outside the max drive: drawn dim, not interactive. */
  outOfRange?: boolean;
}

/** normal: state colours. calm (Quiet): dimmed. grey (Stale / Can't tell): no state colour. */
export type MapMood = 'normal' | 'calm' | 'grey';

export interface MapHandle {
  recenter(): void;
}

export interface MapViewProps {
  home: LatLon | null;
  driveRadiusKm: number | null;
  driveLabel: string;
  showDriveRing: boolean;
  sites: readonly MapSite[];
  bestSiteId: string | null;
  selectedSiteId: string | null;
  mood: MapMood;
  /** Soft shimmer on the best marker (Developing). */
  shimmerBest: boolean;
  /** px of map hidden under the sheet / top chrome; camera framing stays clear of both. */
  bottomInset: number;
  topInset: number;
  onSelectSite?: (id: string) => void;
  /** When set, a tap on the map picks a point (drop-a-pin) instead of selecting sites. */
  onPickPoint?: (p: LatLon) => void;
  /** Candidate stops from the tiles in view (empty below CANDIDATE_MIN_ZOOM). Drawn as quiet dots. */
  candidates: readonly Candidate[];
  selectedCandidateId: string | null;
  /** A tap on a dot (its id), or on empty map (null). */
  onSelectCandidate?: (id: string | null) => void;
  /** After every camera move: zoom and the visible bounds. */
  onViewChange?: (v: { zoom: number; bounds: Bounds }) => void;
  ref?: Ref<MapHandle>;
}

const ONTARIO = { center: [-80.2, 45.6] as [number, number], zoom: 4.6 };
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/**
 * Always shown, so the control never grows when data arrives. The full statements (from the candidate
 * index) are in the Data source panel under "Map and stop data". OpenFreeMap's own credit comes from its TileJSON.
 */
const CUSTOM_ATTRIBUTION = [
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>',
  '<a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer">Stops: ODbL</a>',
  'Contains information under OGL – Canada and OGL – Ontario',
];
/** Half a 44 px target around a tap: dots are small, the hit area is not. */
const HIT_PX = 22;

export function MapView(props: MapViewProps) {
  const { home, driveRadiusKm, driveLabel, showDriveRing, sites, bestSiteId, selectedSiteId, mood, shimmerBest, bottomInset, topInset, ref } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const propsRef = useRef(props);
  const savedCamera = useRef<{ center: [number, number]; zoom: number } | null>(null);
  const markers = useRef(new Map<string, { marker: Marker; el: HTMLButtonElement; label: HTMLSpanElement; flag: HTMLSpanElement }>());
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    propsRef.current = props;
  });

  const padding = (): PaddingOptions => {
    const h = containerRef.current?.clientHeight ?? 800;
    // Never let the padding swallow the map (Full detent leaves almost no map visible).
    const bottom = Math.min(propsRef.current.bottomInset, Math.max(0, h - propsRef.current.topInset - 160));
    return { top: propsRef.current.topInset + 24, bottom: bottom + 24, left: 48, right: 48 };
  };

  const frameHome = () => {
    const m = mapRef.current;
    const p = propsRef.current;
    if (!m || !p.home) return;
    const b = new LngLatBounds();
    if (p.driveRadiusKm) circleRing(p.home, p.driveRadiusKm, 32).forEach((pt) => b.extend(pt));
    else b.extend([p.home.lon, p.home.lat]);
    m.fitBounds(b, { padding: padding(), maxZoom: 9, duration: reducedMotion() ? 0 : 600 });
  };

  useImperativeHandle(ref, () => ({ recenter: frameHome }));

  // Create the map once.
  useEffect(() => {
    if (!containerRef.current) return;
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: containerRef.current,
        style: new URL(styleUrl, window.location.href).href,
        ...ONTARIO,
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        maxPitch: 0,
      });
    } catch {
      setFailed(true);
      return;
    }
    mapRef.current = map;
    map.touchZoomRotate.disableRotation();
    map.addControl(new AttributionControl({ compact: false, customAttribution: CUSTOM_ATTRIBUTION }), 'bottom-left');
    // Dev server only (stripped from builds): lets e2e set the camera and find dots on the canvas.
    if (import.meta.env.DEV) (window as unknown as { __auroraMap?: MapLibreMap }).__auroraMap = map;
    const reportView = () => {
      const b = map.getBounds();
      propsRef.current.onViewChange?.({ zoom: map.getZoom(), bounds: { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() } });
    };
    map.on('webglcontextlost', () => setFailed(true));
    map.on('load', () => {
      addOverlayLayers(map);
      setReady(true);
      reportView();
    });
    map.on('moveend', reportView);
    map.on('click', (e) => {
      const p = propsRef.current;
      if (p.onPickPoint) return p.onPickPoint({ lat: e.lngLat.lat, lon: e.lngLat.lng });
      if (!p.onSelectCandidate || !map.getLayer('cand-dots')) return;
      const { x, y } = e.point;
      const hits = map.queryRenderedFeatures([[x - HIT_PX, y - HIT_PX], [x + HIT_PX, y + HIT_PX]], { layers: ['cand-dots'] });
      let best: { id: string; d: number } | null = null;
      for (const f of hits) {
        const id = f.properties?.id;
        if (typeof id !== 'string' || f.geometry.type !== 'Point') continue;
        const pt = map.project(f.geometry.coordinates as [number, number]);
        const d = Math.hypot(pt.x - x, pt.y - y);
        if (!best || d < best.d) best = { id, d };
      }
      p.onSelectCandidate(best?.id ?? null);
    });
    const live = markers.current;
    return () => {
      live.clear();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Home + straight-line drive ring.
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m) return;
    const homeData: GeoJSON.FeatureCollection = home
      ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [home.lon, home.lat] } }] }
      : EMPTY;
    const ringData: GeoJSON.FeatureCollection =
      home && driveRadiusKm && showDriveRing
        ? {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: { label: `as the crow flies · ${driveLabel}` }, geometry: { type: 'LineString', coordinates: circleRing(home, driveRadiusKm) } }],
          }
        : EMPTY;
    m.getSource<GeoJSONSource>('home')?.setData(homeData);
    m.getSource<GeoJSONSource>('drive-ring')?.setData(ringData);
  }, [ready, home, driveRadiusKm, driveLabel, showDriveRing]);

  // Frame home when it (or the radius) changes. frameHome reads the latest props from a ref.
  useEffect(() => {
    if (ready && home) frameHome();
  }, [ready, home?.lat, home?.lon, driveRadiusKm]);

  // Out-of-range sites: a dim, non-interactive layer.
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m) return;
    m.getSource<GeoJSONSource>('sites-out')?.setData({
      type: 'FeatureCollection',
      features: sites.filter((s) => s.outOfRange).map((s) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })),
    });
  }, [ready, sites]);

  // Candidate stops: canvas dots (thousands at a time would be too many DOM buttons). The briefing's
  // "Other stops near here" list is their keyboard and screen-reader alternative.
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m) return;
    m.getSource<GeoJSONSource>('cands')?.setData({
      type: 'FeatureCollection',
      features: props.candidates.map((c) => ({ type: 'Feature', properties: { id: c.id, muted: isMuted(c) }, geometry: { type: 'Point', coordinates: [c.lon, c.lat] } })),
    });
  }, [ready, props.candidates]);
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m) return;
    const c = props.selectedCandidateId ? props.candidates.find((x) => x.id === props.selectedCandidateId) : undefined;
    m.getSource<GeoJSONSource>('cand-sel')?.setData(c ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [c.lon, c.lat] } }] } : EMPTY);
  }, [ready, props.selectedCandidateId, props.candidates]);

  // In-range sites: real buttons, so they have screen-reader labels and 44 px hit targets.
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m) return;
    const live = markers.current;
    const keep = new Set<string>();
    for (const s of sites) {
      if (s.outOfRange) continue;
      keep.add(s.id);
      let entry = live.get(s.id);
      if (!entry) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'mk';
        const dot = document.createElement('span');
        dot.className = 'mk__dot';
        const label = document.createElement('span');
        label.className = 'mk__label';
        label.setAttribute('aria-hidden', 'true');
        const flag = document.createElement('span');
        flag.className = 'mk__flag';
        flag.setAttribute('aria-hidden', 'true');
        el.append(dot, label, flag);
        const id = s.id;
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          propsRef.current.onSelectSite?.(id);
        });
        entry = { marker: new Marker({ element: el }).setLngLat([s.lon, s.lat]).addTo(m), el, label, flag };
        live.set(s.id, entry);
      }
      const best = s.id === bestSiteId;
      const selected = s.id === selectedSiteId;
      entry.el.setAttribute('aria-label', s.spoken);
      entry.el.setAttribute('aria-pressed', String(selected));
      entry.el.style.setProperty('--mk', mood === 'grey' ? '#6b7385' : REC_STATE_META[s.state].color);
      entry.el.style.zIndex = selected ? '3' : best ? '2' : '1';
      entry.el.classList.toggle('mk--best', best);
      entry.el.classList.toggle('mk--sel', selected);
      entry.el.classList.toggle('mk--shimmer', best && shimmerBest);
      entry.el.classList.toggle('mk--calm', mood === 'calm');
      entry.label.textContent = best && s.label ? s.label : '';
      // The best label already carries its own lines; elsewhere the flag sits beside the dot.
      entry.flag.textContent = s.flag && !(best && s.label) ? s.flag : '';
      entry.el.classList.toggle('mk--flagged', Boolean(s.flag));
      entry.marker.setLngLat([s.lon, s.lat]);
    }
    for (const [id, entry] of live) {
      if (keep.has(id)) continue;
      entry.marker.remove();
      live.delete(id);
    }
  }, [ready, sites, bestSiteId, selectedSiteId, mood, shimmerBest]);

  // Selected-site focus: frame home + site above the sheet; restore the previous camera on deselect.
  useEffect(() => {
    const m = mapRef.current;
    if (!ready || !m) return;
    const site = sites.find((s) => s.id === selectedSiteId);
    const duration = reducedMotion() ? 0 : 700;
    if (site && home) {
      if (!savedCamera.current) savedCamera.current = { center: m.getCenter().toArray(), zoom: m.getZoom() };
      const b = new LngLatBounds([home.lon, home.lat], [home.lon, home.lat]).extend([site.lon, site.lat]);
      m.fitBounds(b, { padding: padding(), maxZoom: 9, duration });
    } else if (!selectedSiteId && savedCamera.current) {
      m.easeTo({ ...savedCamera.current, duration });
      savedCamera.current = null;
    }
    // padding() reads the latest insets from a ref; sites/home changes alone should not re-frame.
  }, [ready, selectedSiteId, bottomInset, topInset]);

  return (
    <div className={`map${props.onPickPoint ? ' map--picking' : ''}`} role="region" aria-label="Map of home, drive range and destinations">
      <div ref={containerRef} className="map__canvas" />
      {failed && (
        <div className="map__fail" role="alert">
          This browser can't draw the map (WebGL 2 is unavailable). The destination list still works.
        </div>
      )}
    </div>
  );
}

function addOverlayLayers(map: MapLibreMap) {
  for (const id of ['drive-ring', 'home', 'sites-out', 'cands', 'cand-sel']) map.addSource(id, { type: 'geojson', data: EMPTY });
  // Candidate stops: smaller and greyer than any site marker; greyed further when muted (closed, permit, unknown).
  map.addLayer({
    id: 'cand-dots', type: 'circle', source: 'cands', minzoom: CANDIDATE_MIN_ZOOM,
    paint: {
      'circle-radius': 3.5,
      'circle-color': ['case', ['get', 'muted'], '#5d6a82', '#9aa8c0'],
      'circle-opacity': ['case', ['get', 'muted'], 0.5, 0.85],
      'circle-stroke-color': '#05070d',
      'circle-stroke-width': 1,
    },
  });
  map.addLayer({ id: 'cand-sel', type: 'circle', source: 'cand-sel', minzoom: CANDIDATE_MIN_ZOOM, paint: { 'circle-radius': 6, 'circle-color': '#e8eef8', 'circle-stroke-color': '#2BC4C9', 'circle-stroke-width': 2 } });
  // Inner glow edge, not a filled blob. The ring runs clockwise, so a positive offset is inward.
  map.addLayer({ id: 'drive-ring-glow', type: 'line', source: 'drive-ring', paint: { 'line-color': '#2BC4C9', 'line-width': 14, 'line-offset': 7, 'line-blur': 12, 'line-opacity': 0.22 } });
  map.addLayer({ id: 'drive-ring-line', type: 'line', source: 'drive-ring', paint: { 'line-color': '#2BC4C9', 'line-width': 1.2, 'line-opacity': 0.6, 'line-dasharray': [3, 2] } });
  map.addLayer({
    id: 'drive-ring-label', type: 'symbol', source: 'drive-ring',
    layout: { 'symbol-placement': 'line', 'symbol-spacing': 420, 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, -0.9] },
    paint: { 'text-color': '#9AA8C0', 'text-halo-color': '#05070D', 'text-halo-width': 1.4 },
  });
  map.addLayer({ id: 'home-halo', type: 'circle', source: 'home', paint: { 'circle-radius': 14, 'circle-color': '#2BC4C9', 'circle-opacity': 0.18, 'circle-blur': 0.4 } });
  map.addLayer({ id: 'home-dot', type: 'circle', source: 'home', paint: { 'circle-radius': 5.5, 'circle-color': '#E8EEF8', 'circle-stroke-color': '#05070D', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'sites-out', type: 'circle', source: 'sites-out', paint: { 'circle-radius': 3.5, 'circle-color': '#5d6a82', 'circle-opacity': 0.45 } });
}
