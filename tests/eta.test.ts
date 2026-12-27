import { describe, expect, it } from 'vitest';
import { estimateEtaMinutes, haversineKm } from '../src/services/eta.service';

describe('delivery ETA estimation', () => {
  it('returns zero distance for identical coordinates', () => expect(haversineKm(19, 72, 19, 72)).toBe(0));
  it('adds preparation and travel time', () => {
    const estimate = estimateEtaMinutes(10, 19.076, 72.8777, 19.086, 72.8877);
    expect(estimate.etaMinutes).toBeGreaterThan(10);
    expect(estimate.travelMinutes).toBeGreaterThan(0);
  });
});
