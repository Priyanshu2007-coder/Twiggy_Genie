import type { Diet, Dish, UserProfile } from '../types.js';

const ALIAS_MAP: Record<string, string[]> = {
  peanut: ['peanut', 'peanuts', 'groundnut', 'groundnuts'],
  peanuts: ['peanut', 'peanuts', 'groundnut', 'groundnuts'],
  tree_nut: ['tree_nut', 'tree nut', 'almond', 'cashew', 'walnut', 'pistachio'],
  'tree nut': ['tree_nut', 'tree nut', 'almond', 'cashew', 'walnut', 'pistachio'],
  dairy: ['dairy', 'milk', 'butter', 'cheese', 'cream', 'ghee'],
  shellfish: ['shellfish', 'prawn', 'shrimp', 'crab', 'lobster'],
  egg: ['egg', 'eggs']
};

export function normalizeAllergen(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function allergenConflicts(dishAllergens: string[], userAllergens: string[]): string[] {
  const actual = dishAllergens.map(normalizeAllergen);
  const conflicts = new Set<string>();
  for (const requested of userAllergens.map(normalizeAllergen)) {
    const aliases = ALIAS_MAP[requested] ?? [requested];
    if (aliases.some((alias) => actual.includes(normalizeAllergen(alias)))) conflicts.add(requested);
  }
  return [...conflicts];
}

export function dietAllows(diet: Diet, vegType: Dish['veg_type'], jainFriendly: boolean): boolean {
  switch (diet) {
    case 'veg':
      return vegType === 'veg';
    case 'jain':
      return vegType === 'veg' && jainFriendly;
    case 'eggetarian':
      return vegType === 'veg' || vegType === 'egg';
    case 'nonveg':
      return true;
    default:
      return false;
  }
}

export function dishEligibility(dish: Dish, user: UserProfile): { allowed: boolean; reason?: string; conflicts?: string[] } {
  if (!dish.is_available) return { allowed: false, reason: 'Dish is currently unavailable.' };
  if (!dietAllows(user.diet, dish.veg_type, dish.jain_friendly)) {
    return { allowed: false, reason: `Dish does not satisfy the ${user.diet} dietary profile.` };
  }
  if (user.allergens.length > 0 && !dish.allergens_known) {
    return { allowed: false, reason: 'Ingredient/allergen information is unknown for this dish.' };
  }
  const conflicts = allergenConflicts(dish.allergens ?? [], user.allergens ?? []);
  if (conflicts.length) {
    return { allowed: false, reason: `Dish conflicts with declared allergen(s): ${conflicts.join(', ')}.`, conflicts };
  }
  return { allowed: true };
}
