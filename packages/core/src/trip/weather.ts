// Wind chill (Environment and Climate Change Canada) and clothing guidance from the ECCC wind-chill risk categories.

export type WindChill =
  | { valid: true; valueC: number }
  | { valid: false; reason: 'missing' | 'too-warm' | 'too-calm'; text: string };

/** ECCC: W = 13.12 + 0.6215·T − 11.37·V^0.16 + 0.3965·T·V^0.16, defined only for T ≤ 10 °C and V ≥ 5 km/h (10-m wind). */
export function windChill(tempC: number | null, windKmh: number | null): WindChill {
  if (tempC === null || windKmh === null || !Number.isFinite(tempC) || !Number.isFinite(windKmh)) {
    return { valid: false, reason: 'missing', text: 'No wind chill: temperature or wind is missing in this data' };
  }
  if (tempC > 10) return { valid: false, reason: 'too-warm', text: 'Wind chill applies only at 10 °C or colder' };
  if (windKmh < 5) return { valid: false, reason: 'too-calm', text: 'Wind under 5 km/h: wind chill does not apply' };
  const v = windKmh ** 0.16;
  return { valid: true, valueC: 13.12 + 0.6215 * tempC - 11.37 * v + 0.3965 * tempC * v };
}

export type ClothingBand = 'above-freezing' | 'low' | 'moderate' | 'high' | 'very-high' | 'severe' | 'extreme';

/** ECCC wind-chill risk categories, by the rounded value (°C); "above-freezing" is ours, for values above 0. */
export function clothingBand(feelsLikeC: number): ClothingBand {
  const w = Math.round(feelsLikeC);
  if (w > 0) return 'above-freezing';
  if (w >= -9) return 'low';
  if (w >= -27) return 'moderate';
  if (w >= -39) return 'high';
  if (w >= -47) return 'very-high';
  if (w >= -54) return 'severe';
  return 'extreme';
}

export const CLOTHING: Record<ClothingBand, { risk: string; advice: string }> = {
  'above-freezing': { risk: 'Above freezing', advice: 'A warm jacket, hat and gloves. Standing still for an hour feels much colder than the number.' },
  low: { risk: 'Low risk', advice: 'Winter jacket, hat, gloves and warm boots. Stay dry.' },
  moderate: { risk: 'Moderate risk', advice: 'Insulated layers, winter coat, hat, mitts, a scarf or face cover and winter boots. Long exposure without cover can cause hypothermia.' },
  high: { risk: 'High risk: exposed skin can freeze in 10 to 30 minutes', advice: 'Cover all skin: face mask, mitts, insulated layers. Warm up in the car often.' },
  'very-high': { risk: 'Very high risk: exposed skin can freeze in 5 to 10 minutes', advice: 'Cover all skin and keep time outside short. Watch each other for frostbite.' },
  severe: { risk: 'Severe risk: exposed skin can freeze in 2 to 5 minutes', advice: 'Watch from the car where you can. Step out only briefly, fully covered.' },
  extreme: { risk: 'Extreme risk: exposed skin can freeze in under 2 minutes', advice: 'Outdoor conditions are hazardous. Stay in the car.' },
};

/** The value the band is based on: the wind chill when it applies, else the air temperature; null without a temperature. */
export function feelsLike(tempC: number | null, wc: WindChill): number | null {
  if (wc.valid) return wc.valueC;
  return tempC !== null && Number.isFinite(tempC) ? tempC : null;
}
