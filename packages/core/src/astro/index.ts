// §7 darkness and moon, computed with suncalc 2.x (degrees, UTC instants).
import { getMoonIllumination, getMoonPosition, getPosition } from 'suncalc';
import type { DarkClass, MoonClass } from '../types/index.ts';
import { M0 } from '../method/m0.ts';

export interface SlotAstro {
  sunAltDeg: number; // the brighter end of the slot (conservative for the darkness gate)
  dark: DarkClass;
  moonIllum: number;
  moonAltDeg: number; // at the slot midpoint
  moon: MoonClass;
}

export function darkClass(sunAltDeg: number): DarkClass {
  if (sunAltDeg > M0.notDarkAboveDeg) return 'not-dark';
  return sunAltDeg <= M0.fullyDarkAtOrBelowDeg ? 'fully-dark' : 'twilight-dark';
}

/** Complete partition (§7): below the horizon or < 25% → negligible; > 60% and > 10° up → bright; else some. */
export function moonClass(illum: number, altDeg: number): MoonClass {
  if (altDeg <= 0 || illum < M0.moonNegligibleIllum) return 'negligible';
  if (illum > M0.moonBrightIllum && altDeg > M0.moonBrightAltDeg) return 'bright';
  return 'some';
}

/** Moon illumination per slot midpoint; independent of the site, so computed once per bundle. */
export function moonIllumination(slotStartMs: number, slots: number, slotMin: number): Float64Array {
  const out = new Float64Array(slots);
  for (let i = 0; i < slots; i++) out[i] = getMoonIllumination(new Date(slotStartMs + (i + 0.5) * slotMin * 60_000)).fraction;
  return out;
}

export function slotAstro(lat: number, lon: number, slotStartMs: number, slots: number, slotMin: number, illum: Float64Array): SlotAstro[] {
  const step = slotMin * 60_000;
  const edges: number[] = [];
  for (let i = 0; i <= slots; i++) edges.push(getPosition(new Date(slotStartMs + i * step), lat, lon).altitude);
  const out: SlotAstro[] = [];
  for (let i = 0; i < slots; i++) {
    const sunAltDeg = Math.max(edges[i]!, edges[i + 1]!);
    const moonAltDeg = getMoonPosition(new Date(slotStartMs + (i + 0.5) * step), lat, lon).altitude;
    const moonIllum = illum[i]!;
    out.push({ sunAltDeg, dark: darkClass(sunAltDeg), moonIllum, moonAltDeg, moon: moonClass(moonIllum, moonAltDeg) });
  }
  return out;
}
