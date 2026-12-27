import { describe, expect, it } from 'vitest';
import { allergenConflicts, dietAllows, dishEligibility } from '../src/services/eligibility.service';
import type { Dish, UserProfile } from '../src/types';

const user = (diet: UserProfile['diet'], allergens: string[]): UserProfile => ({
  id: 'u1', email: null, name: null, address: null, city: 'Bengaluru', diet,
  allergens, default_budget: 500, delivery_lat: 12.97, delivery_lng: 77.59
});
const dish = (overrides: Partial<Dish> = {}): Dish => ({
  id: 'D1', restaurant_id: 'R1', name: 'Test dish', veg_type: 'veg', jain_friendly: true,
  spice_level: 3, allergens: [], allergens_known: true, price: 100, prep_minutes: 10,
  rating: 4, is_available: true, ...overrides
});

describe('diet and allergen guardrails', () => {
  it('does not treat egg as vegetarian', () => expect(dietAllows('veg', 'egg', false)).toBe(false));
  it('allows egg for eggetarian users', () => expect(dietAllows('eggetarian', 'egg', false)).toBe(true));
  it('requires Jain-friendly veg dish for Jain users', () => expect(dietAllows('jain', 'veg', false)).toBe(false));
  it('normalizes peanut aliases', () => expect(allergenConflicts(['peanut'], ['peanuts'])).toContain('peanuts'));
  it('rejects an allergen conflict', () => expect(dishEligibility(dish({ allergens: ['dairy'] }), user('veg', ['dairy'])).allowed).toBe(false));
  it('fails closed when allergen data is unknown', () => expect(dishEligibility(dish({ allergens_known: false }), user('veg', ['peanut'])).allowed).toBe(false));
  it('accepts an eligible vegan dish for a vegetarian user', () => expect(dishEligibility(dish(), user('veg', [])).allowed).toBe(true));
});
