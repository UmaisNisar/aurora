import type { LatLon } from '@aurora/core';

/**
 * Driving directions in the phone's maps app, to the destination only. No origin is sent: the maps app starts from
 * the phone's own location, so Aurora's start point never leaves the device (PRODUCT_SPEC section 9).
 */
export function routeHref(dest: LatLon, ios: boolean): string {
  const at = `${dest.lat.toFixed(5)},${dest.lon.toFixed(5)}`;
  return ios
    ? `https://maps.apple.com/?daddr=${at}&dirflg=d`
    : `https://www.google.com/maps/dir/?api=1&destination=${at}&travelmode=driving`;
}

/** iPhone, iPod, or an iPad (which reports itself as a touch Mac). */
export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
