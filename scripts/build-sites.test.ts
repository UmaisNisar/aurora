import { describe, expect, it } from 'vitest';
import { excludeReason } from './build-sites.ts';

describe('site safety excludes (maps-routing-destinations.md §6)', () => {
  it('accepts mapped public stopping places', () => {
    expect(excludeReason({ amenity: 'parking', access: 'yes' })).toBeNull();
    expect(excludeReason({ leisure: 'slipway' })).toBeNull();
    expect(excludeReason({ tourism: 'viewpoint' })).toBeNull();
    expect(excludeReason({ natural: 'beach' })).toBeNull();
    expect(excludeReason({ amenity: 'parking', access: 'permit' })).toBeNull(); // kept, labelled permit-required
  });

  it('rejects private, street-side, military and non-stopping objects', () => {
    expect(excludeReason({ amenity: 'parking', access: 'private' })).toBe('access=private');
    expect(excludeReason({ amenity: 'parking', access: 'customers' })).toBe('access=customers');
    expect(excludeReason({ amenity: 'parking', parking: 'street_side' })).toBe('parking=street_side');
    expect(excludeReason({ amenity: 'parking', landuse: 'military' })).toBe('military');
    expect(excludeReason({ highway: 'footway' })).toMatch(/^not a parking area/);
  });
});
