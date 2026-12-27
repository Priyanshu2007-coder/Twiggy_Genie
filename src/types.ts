export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';
export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

export interface UserProfile {
  [key: string]: unknown;
  id: string;
  email: string | null;
  name: string | null;
  address: string | null;
  city: string;
  diet: Diet;
  allergens: string[];
  default_budget: number;
  delivery_lat: number | null;
  delivery_lng: number | null;
}

export interface Restaurant {
  [key: string]: unknown;
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  [key: string]: unknown;
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  allergens_known: boolean;
  price: number;
  prep_minutes: number;
  rating: number;
  is_available: boolean;
}

export interface CartItemView {
  id: string;
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  allergens: string[];
  allergens_known?: boolean;
  veg_type: VegType;
  jain_friendly?: boolean;
  spice_level: number;
}

export interface CartView {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  version: number;
  budget_cap: number;
  budget_is_explicit: boolean;
  items: CartItemView[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
}

export interface SearchOptions {
  query?: string;
  cuisine?: string;
  city?: string;
  max_budget?: number;
  max_eta_minutes?: number;
  min_rating?: number;
  spice_level?: number;
  limit?: number;
}

export interface ToolTrace {
  type: 'tool_call' | 'tool_result' | 'tool_error';
  toolName: string;
  input?: unknown;
  output?: unknown;
  error?: string;
}
