import { describe, expect, it } from 'vitest';
import { calculatePrice } from '../src/services/pricing.service';

describe('order price calculation', () => {
  it('adds delivery and 5% tax with rounding', () => expect(calculatePrice(200)).toEqual({ subtotal: 200, deliveryFee: 30, taxes: 10, total: 240 }));
  it('does not charge delivery for an empty cart', () => expect(calculatePrice(0).total).toBe(0));
});
