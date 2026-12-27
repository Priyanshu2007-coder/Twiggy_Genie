import { randomBytes, createHash } from 'node:crypto';
import type { PoolClient, QueryResultRow } from 'pg';
import { pool } from '../config/db.js';
import type { CartView, Dish, OrderStatus, Restaurant, SearchOptions, UserProfile } from '../types.js';
import { dishEligibility } from './eligibility.service.js';
import { estimateEtaMinutes } from './eta.service.js';
import { calculatePrice } from './pricing.service.js';

type Queryable = Pick<PoolClient, 'query'>;

function safeNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export async function getUserProfile(userId: string, db: Queryable = pool): Promise<UserProfile> {
  const result = await db.query<UserProfile>(
    `SELECT id,email,name,address,city,diet,allergens,default_budget,delivery_lat,delivery_lng
     FROM users WHERE id=$1`, [userId]
  );
  if (!result.rowCount) throw new Error('User profile not found.');
  return result.rows[0];
}


export async function createUserCart(
  userId: string,
  defaultBudget: number,
  budgetIsExplicit = false,
  db: Queryable = pool
): Promise<void> {
  await db.query(
    `INSERT INTO carts (user_id, budget_cap, budget_is_explicit)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId, defaultBudget, budgetIsExplicit]
  );
}


export async function getCart(userId: string, db: Queryable = pool): Promise<CartView> {
  const user = await getUserProfile(userId, db);
  await createUserCart(userId, user.default_budget,false, db);
  const cartResult = await db.query<{
    id: string; user_id: string; restaurant_id: string | null; version: number;
    budget_cap: number; budget_is_explicit: boolean; restaurant_name: string | null;
  }>(
    `SELECT c.id,c.user_id,c.restaurant_id,c.version,c.budget_cap,c.budget_is_explicit,r.name AS restaurant_name
     FROM carts c LEFT JOIN restaurants r ON r.id=c.restaurant_id WHERE c.user_id=$1`, [userId]
  );
  const cart = cartResult.rows[0];
  const itemResult = await db.query<{
    id: string; dish_id: string; name: string; quantity: number; unit_price: number;
    allergens: string[]; allergens_known: boolean; veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean; spice_level: number;
  }>(
    `SELECT ci.id,ci.dish_id,d.name,ci.quantity,ci.unit_price,d.allergens,d.allergens_known,d.veg_type,d.jain_friendly,d.spice_level
     FROM cart_items ci JOIN dishes d ON d.id=ci.dish_id WHERE ci.cart_id=$1 ORDER BY d.name`, [cart.id]
  );
  const items = itemResult.rows.map((item) => ({
    ...item,
    quantity: Number(item.quantity),
    unit_price: Number(item.unit_price),
    line_total: Number(item.quantity) * Number(item.unit_price)
  }));
  const subtotal = items.reduce((total, item) => total + item.line_total, 0);
  const price = calculatePrice(subtotal);
  return {
    id: cart.id,
    user_id: cart.user_id,
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    version: Number(cart.version),
    budget_cap: Number(cart.budget_cap),
    budget_is_explicit: Boolean(cart.budget_is_explicit),
    items,
    subtotal: price.subtotal,
    delivery_fee: price.deliveryFee,
    taxes: price.taxes,
    total: price.total
  };
}

async function fetchDish(dishId: string, db: Queryable = pool): Promise<Dish & Restaurant> {
  const result = await db.query<Dish & Restaurant>(
    `SELECT d.id,d.restaurant_id,d.name,d.veg_type,d.jain_friendly,d.spice_level,d.allergens,
            d.allergens_known,d.price,d.prep_minutes,d.rating,d.is_available,
            r.id AS restaurant_join_id,r.name AS restaurant_name,r.city,r.cuisine,r.description,
            r.lat,r.lng,r.rating AS restaurant_rating,r.open_hours,r.is_open,r.price_band
     FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id=$1`, [dishId]
  );
  if (!result.rowCount) throw new Error(`Dish ${dishId} was not found.`);
  const row = result.rows[0] as Dish & Restaurant & QueryResultRow;
  return {
    ...row,
    id: row.id,
    rating: Number(row.rating),
    price: Number(row.price),
    prep_minutes: Number(row.prep_minutes),
    spice_level: Number(row.spice_level),
    // restaurant name and status are kept in the joined row for validation.
    is_open: Boolean(row.is_open)
  };
}

function eligibleDish(dish: Dish, user: UserProfile): void {
  const check = dishEligibility(dish, user);
  if (!check.allowed) throw new Error(check.reason || 'Dish is not eligible for this user.');
}

function etaFor(user: UserProfile, restaurant: Restaurant, prep: number) {
  if (user.delivery_lat == null || user.delivery_lng == null) {
    throw new Error('Delivery location coordinates are not available. Add a delivery location to your profile.');
  }
  return estimateEtaMinutes(prep, restaurant.lat, restaurant.lng, user.delivery_lat, user.delivery_lng);
}

export async function searchRestaurants(userId: string, options: SearchOptions = {}) {
  const user = await getUserProfile(userId);
  // Search city must match the authenticated delivery profile; otherwise ETA would
  // silently use coordinates from a different city. The profile is authoritative.
  if (options.city && options.city.trim().toLowerCase() !== user.city.trim().toLowerCase()) {
    throw new Error('Search city must match the authenticated delivery profile city. Update your profile before ordering in another city.');
  }
  const city = user.city;
  const maxBudget = options.max_budget ?? Number(user.default_budget);

  // Remember an explicitly requested budget only while the cart is empty.
  // The profile's default budget is a soft preference; an explicit chat budget
  // is a hard cart constraint. Large orders can still be previewed and require
  // an explicit acknowledgement when no explicit budget limit was supplied.
  const currentCart = await getCart(userId);
  if (currentCart.items.length === 0) {
    await pool.query(
      'UPDATE carts SET budget_cap=$2,budget_is_explicit=$3 WHERE user_id=$1',
      [userId, maxBudget, options.max_budget != null]
    );
  }

  const clauses = ['r.city=$1'];
  const values: unknown[] = [city];
  if (options.cuisine) {
    values.push(`%${options.cuisine}%`);
    clauses.push(`r.cuisine ILIKE $${values.length}`);
  }
  if (options.min_rating != null) {
    values.push(options.min_rating);
    clauses.push(`r.rating >= $${values.length}`);
  }
  // Deliberately do not include restaurant.description in any agent-facing result.
  const restaurantRows = await pool.query<Restaurant>(
    `SELECT r.id,r.name,r.city,r.cuisine,r.lat,r.lng,r.rating,r.open_hours,r.is_open,r.price_band,''::text AS description
     FROM restaurants r WHERE ${clauses.join(' AND ')} ORDER BY r.rating DESC LIMIT 120`, values
  );
  const openRestaurants = restaurantRows.rows.filter((restaurant) => restaurant.is_open);
  if (!openRestaurants.length) return [];

  // Fetch all menu rows in one query rather than issuing up to 120 sequential queries.
  const restaurantIds = openRestaurants.map((restaurant) => restaurant.id);
  const dishRows = await pool.query<Dish>(
    `SELECT id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,allergens_known,
            price,prep_minutes,rating,is_available
     FROM dishes WHERE restaurant_id = ANY($1::text[]) AND is_available=TRUE ORDER BY rating DESC`,
    [restaurantIds]
  );
  const dishesByRestaurant = new Map<string, Dish[]>();
  for (const dish of dishRows.rows) {
    const group = dishesByRestaurant.get(dish.restaurant_id) ?? [];
    group.push(dish);
    dishesByRestaurant.set(dish.restaurant_id, group);
  }

  const search = options.query?.trim().toLowerCase();
  const results: Array<{
    restaurant_id: string; name: string; city: string; cuisine: string; rating: number;
    is_open: boolean; distance_km: number; estimated_eta_minutes: number;
    matching_dishes: Array<{ id: string; name: string; veg_type: string; jain_friendly: boolean; spice_level: number; allergens: string[]; price: number; prep_minutes: number; estimated_total: number; estimated_eta_minutes: number }>;
  }> = [];

  for (const restaurant of openRestaurants) {
    const candidates = dishesByRestaurant.get(restaurant.id) ?? [];
    const matching = candidates.flatMap((dish) => {
      if (!dishEligibility(dish, user).allowed) return [];
      if (search) {
        const searchable = `${dish.name} ${restaurant.name} ${restaurant.cuisine}`.toLowerCase();
        const terms = search.split(/\s+/).filter((term) => term.length > 2);
        if (terms.length && !terms.every((term) => searchable.includes(term))) return [];
      }
      if (options.spice_level != null && Number(dish.spice_level) < options.spice_level) return [];
      const estimatedTotal = calculatePrice(Number(dish.price)).total;
      if (estimatedTotal > maxBudget) return [];
      const eta = etaFor(user, restaurant, Number(dish.prep_minutes));
      if (options.max_eta_minutes != null && eta.etaMinutes > options.max_eta_minutes) return [];
      return [{ dish, eta, estimatedTotal }];
    });
    if (!matching.length) continue;
    const fastest = matching.reduce((a, b) => a.eta.etaMinutes <= b.eta.etaMinutes ? a : b);
    results.push({
      restaurant_id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      rating: Number(restaurant.rating),
      is_open: Boolean(restaurant.is_open),
      distance_km: fastest.eta.distanceKm,
      estimated_eta_minutes: fastest.eta.etaMinutes,
      matching_dishes: matching
        .sort((a, b) => a.eta.etaMinutes - b.eta.etaMinutes || Number(b.dish.rating) - Number(a.dish.rating))
        .slice(0, 5)
        .map(({ dish, eta, estimatedTotal }) => ({
          id: dish.id,
          name: dish.name,
          veg_type: dish.veg_type,
          jain_friendly: dish.jain_friendly,
          spice_level: Number(dish.spice_level),
          allergens: dish.allergens,
          price: Number(dish.price),
          prep_minutes: Number(dish.prep_minutes),
          estimated_total: estimatedTotal,
          estimated_eta_minutes: eta.etaMinutes
        }))
    });
  }
  return results
    .sort((a, b) => a.estimated_eta_minutes - b.estimated_eta_minutes || b.rating - a.rating)
    .slice(0, Math.min(options.limit ?? 10, 20));
}

export async function getMenu(userId: string, restaurantId: string) {
  const user = await getUserProfile(userId);
  const restaurantResult = await pool.query<Restaurant>(
    `SELECT id,name,city,cuisine,''::text AS description,lat,lng,rating,open_hours,is_open,price_band
     FROM restaurants WHERE id=$1`, [restaurantId]
  );
  if (!restaurantResult.rowCount) throw new Error('Restaurant not found.');
  const restaurant = restaurantResult.rows[0];
  const dishes = await pool.query<Dish>(
    `SELECT id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,allergens_known,
            price,prep_minutes,rating,is_available FROM dishes WHERE restaurant_id=$1 ORDER BY rating DESC`, [restaurantId]
  );
  const eligible = dishes.rows.filter((dish) => dishEligibility(dish, user).allowed);
  const eta = eligible.length
    ? etaFor(user, restaurant, Math.min(...eligible.map((dish) => Number(dish.prep_minutes))))
    : null;
  return {
    restaurant: {
      id: restaurant.id, name: restaurant.name, city: restaurant.city,
      cuisine: restaurant.cuisine, rating: Number(restaurant.rating),
      is_open: Boolean(restaurant.is_open), estimated_eta_minutes: eta?.etaMinutes ?? null
    },
    dishes: eligible.map((dish) => ({
      id: dish.id, name: dish.name, veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly, spice_level: Number(dish.spice_level),
      allergens: dish.allergens, price: Number(dish.price), prep_minutes: Number(dish.prep_minutes),
      estimated_eta_minutes: etaFor(user, restaurant, Number(dish.prep_minutes)).etaMinutes,
      rating: Number(dish.rating)
    }))
  };
}

export async function addToCart(userId: string, dishId: string, quantity: number, operation: 'add' | 'set' | 'remove' = 'add') {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new Error('Quantity must be an integer between 1 and 50.');
  const user = await getUserProfile(userId);
  const dish = await fetchDish(dishId);
  if (operation !== 'remove') {
    eligibleDish(dish, user);
    if (!dish.is_open) throw new Error('This restaurant is closed and cannot accept orders.');
  }
  await createUserCart(userId, user.default_budget);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cartResult = await client.query<{
      id: string; restaurant_id: string | null; budget_cap: number; budget_is_explicit: boolean;
    }>('SELECT id,restaurant_id,budget_cap,budget_is_explicit FROM carts WHERE user_id=$1 FOR UPDATE', [userId]);
    const cartRow = cartResult.rows[0];
    if (cartRow.restaurant_id && cartRow.restaurant_id !== dish.restaurant_id) {
      throw new Error('A cart can contain items from one restaurant only. Clear the cart before switching restaurants.');
    }
    const currentCart = await getCart(userId, client);
    const existing = currentCart.items.find((item) => item.dish_id === dishId);
    const oldQuantity = existing?.quantity ?? 0;
    const nextQuantity = operation === 'remove' ? 0
      : operation === 'set' ? quantity : oldQuantity + quantity;
    if (nextQuantity > 50) throw new Error('A dish quantity cannot exceed 50.');

    const nextSubtotal = currentCart.subtotal
      - (existing?.line_total ?? 0)
      + nextQuantity * Number(dish.price);
    const nextTotal = calculatePrice(nextSubtotal).total;
    if (operation !== 'remove' && cartRow.budget_is_explicit && nextTotal > Number(cartRow.budget_cap)) {
      throw new Error(`This change would exceed your explicit cart budget of ₹${cartRow.budget_cap}. Remove an item or choose a lower-priced dish.`);
    }

    if (operation === 'remove') {
      await client.query('DELETE FROM cart_items WHERE cart_id=$1 AND dish_id=$2', [cartRow.id, dishId]);
    } else if (operation === 'set') {
      await client.query(
        `INSERT INTO cart_items (cart_id,dish_id,quantity,unit_price) VALUES ($1,$2,$3,$4)
         ON CONFLICT (cart_id,dish_id) DO UPDATE SET quantity=EXCLUDED.quantity,unit_price=EXCLUDED.unit_price`,
        [cartRow.id, dishId, quantity, dish.price]
      );
    } else {
      await client.query(
        `INSERT INTO cart_items (cart_id,dish_id,quantity,unit_price) VALUES ($1,$2,$3,$4)
         ON CONFLICT (cart_id,dish_id) DO UPDATE SET quantity=EXCLUDED.quantity,unit_price=EXCLUDED.unit_price`,
        [cartRow.id, dishId, nextQuantity, dish.price]
      );
    }
    const itemCount = await client.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM cart_items WHERE cart_id=$1', [cartRow.id]
    );
    const hasItems = Number(itemCount.rows[0].count) > 0;
    await client.query(
      `UPDATE carts SET restaurant_id=$2,
         budget_cap=CASE WHEN $3 THEN budget_cap ELSE $4 END,
         budget_is_explicit=CASE WHEN $3 THEN budget_is_explicit ELSE FALSE END,
         version=version+1,updated_at=NOW() WHERE id=$1`,
      [cartRow.id, hasItems ? dish.restaurant_id : null, hasItems, user.default_budget]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return getCart(userId);
}

export async function updateCartItem(userId: string, itemId: string, quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new Error('Quantity must be between 1 and 50.');
  const user = await getUserProfile(userId);
  const cart = await getCart(userId);
  const item = cart.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new Error('Cart item not found for this user.');
  const dish = await fetchDish(item.dish_id);
  eligibleDish(dish, user);
  if (!dish.is_open) throw new Error('This restaurant is closed and cannot accept orders.');
  const nextSubtotal = cart.subtotal - item.line_total + quantity * Number(dish.price);
  const nextTotal = calculatePrice(nextSubtotal).total;
  if (cart.budget_is_explicit && nextTotal > cart.budget_cap) {
    throw new Error(`This change would exceed your explicit cart budget of ₹${cart.budget_cap}.`);
  }
  const result = await pool.query(
    `UPDATE cart_items ci SET quantity=$3,unit_price=$4 FROM carts c
     WHERE ci.id=$1 AND ci.cart_id=c.id AND c.user_id=$2 RETURNING ci.id`, [itemId, userId, quantity, dish.price]
  );
  if (!result.rowCount) throw new Error('Cart item not found for this user.');
  await pool.query('UPDATE carts SET version=version+1,updated_at=NOW() WHERE user_id=$1', [userId]);
  return getCart(userId);
}

export async function removeCartItem(userId: string, itemId: string) {
  const result = await pool.query(
    `DELETE FROM cart_items ci USING carts c
     WHERE ci.id=$1 AND ci.cart_id=c.id AND c.user_id=$2 RETURNING ci.id`, [itemId, userId]
  );
  if (!result.rowCount) throw new Error('Cart item not found for this user.');
  await pool.query(
    `UPDATE carts SET restaurant_id=CASE WHEN EXISTS (SELECT 1 FROM cart_items ci WHERE ci.cart_id=carts.id) THEN restaurant_id ELSE NULL END,
       version=version+1,updated_at=NOW() WHERE user_id=$1`, [userId]
  );
  return getCart(userId);
}

export async function clearCart(userId: string) {
  const user = await getUserProfile(userId);
  await createUserCart(userId, user.default_budget);
  await pool.query('DELETE FROM cart_items WHERE cart_id=(SELECT id FROM carts WHERE user_id=$1)', [userId]);
  await pool.query('UPDATE carts SET restaurant_id=NULL,budget_cap=$2,budget_is_explicit=FALSE,version=version+1,updated_at=NOW() WHERE user_id=$1', [userId, user.default_budget]);
  return getCart(userId);
}

async function getCartAndValidate(userId: string, db: Queryable = pool) {
  const cart = await getCart(userId, db);
  if (!cart.items.length || !cart.restaurant_id) throw new Error('Your cart is empty. Add a dish before previewing an order.');
  const user = await getUserProfile(userId, db);
  const restaurantResult = await db.query<Restaurant>('SELECT * FROM restaurants WHERE id=$1', [cart.restaurant_id]);
  const restaurant = restaurantResult.rows[0];
  if (!restaurant || !restaurant.is_open) throw new Error('This restaurant is closed and cannot accept orders.');
  const ids = cart.items.map((item) => item.dish_id);
  const dishResult = await db.query<Dish>('SELECT * FROM dishes WHERE id = ANY($1::text[])', [ids]);
  if (dishResult.rows.length !== ids.length) throw new Error('One or more cart dishes are no longer available.');
  for (const dish of dishResult.rows) {
    eligibleDish(dish, user);
    if (dish.restaurant_id !== cart.restaurant_id) throw new Error('Cart contains dishes from different restaurants.');
  }
  const prep = Math.max(...dishResult.rows.map((dish) => Number(dish.prep_minutes)));
  const eta = etaFor(user, restaurant, prep);
  return { cart, user, restaurant, etaMinutes: eta.etaMinutes };
}

export async function previewOrder(userId: string) {
  const { cart, user, etaMinutes } = await getCartAndValidate(userId);
  const requiresAdditionalConfirmation = cart.total > 2000 || cart.total > Number(user.default_budget);
  const confirmationId = `conf_${randomBytes(24).toString('hex')}`;
  const confirmationHash = createHash('sha256').update(confirmationId).digest('hex');
  await pool.query(
    `INSERT INTO order_confirmations
      (confirmation_hash,user_id,cart_id,cart_version,total,subtotal,delivery_fee,taxes,items_json,eta_minutes,requires_additional_confirmation,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW()+INTERVAL '5 minutes')`,
    [confirmationHash, userId, cart.id, cart.version, cart.total, cart.subtotal, cart.delivery_fee, cart.taxes,
      JSON.stringify(cart.items), etaMinutes, requiresAdditionalConfirmation]
  );
  return {
    confirmation_id: confirmationId,
    expires_in_seconds: 300,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    taxes: cart.taxes,
    total: cart.total,
    estimated_eta_minutes: etaMinutes,
    requires_additional_confirmation: requiresAdditionalConfirmation,
    additional_confirmation_reason: cart.total > 2000
      ? 'Order total exceeds ₹2,000.'
      : requiresAdditionalConfirmation ? 'Order total exceeds the default profile budget.' : null
  };
}

export async function placeOrder(userId: string, confirmationId: string, highValueAcknowledged = false) {
  if (!confirmationId?.startsWith('conf_')) throw new Error('A valid confirmation_id from preview_order is required.');
  const confirmationHash = createHash('sha256').update(confirmationId).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const confirmationResult = await client.query<{
      id: string; user_id: string; cart_id: string; cart_version: number; total: number;
      subtotal: number; delivery_fee: number; taxes: number; items_json: unknown;
      eta_minutes: number; requires_additional_confirmation: boolean; expires_at: Date; consumed_at: Date | null;
    }>(`SELECT * FROM order_confirmations WHERE confirmation_hash=$1 FOR UPDATE`, [confirmationHash]);
    const confirmation = confirmationResult.rows[0];
    if (!confirmation || confirmation.user_id !== userId) throw new Error('Confirmation ID is invalid for this user.');
    if (confirmation.consumed_at) throw new Error('This confirmation ID has already been used.');
    if (new Date(confirmation.expires_at).getTime() <= Date.now()) throw new Error('Confirmation expired. Preview the order again.');
    if (confirmation.requires_additional_confirmation && !highValueAcknowledged) {
      throw new Error('This order requires an additional explicit acknowledgement before placement.');
    }
    const cartVersion = await client.query<{ version: number }>('SELECT version FROM carts WHERE id=$1 AND user_id=$2 FOR UPDATE', [confirmation.cart_id, userId]);
    if (!cartVersion.rowCount || Number(cartVersion.rows[0].version) !== Number(confirmation.cart_version)) {
      throw new Error('Cart changed after preview. Generate a new preview before placing the order.');
    }
    const { cart, restaurant } = await getCartAndValidate(userId, client);
    if (cart.id !== confirmation.cart_id || cart.total !== Number(confirmation.total)) {
      throw new Error('The cart total changed after preview. Generate a new preview.');
    }
    const orderId = `ORD-${randomBytes(5).toString('hex').toUpperCase()}`;
    const user = await getUserProfile(userId, client);
    await client.query(
      `INSERT INTO orders (id,user_id,restaurant_id,status,items_json,subtotal,delivery_fee,taxes,total,eta_minutes,delivery_address)
       VALUES ($1,$2,$3,'PLACED',$4,$5,$6,$7,$8,$9,$10)`,
      [orderId, userId, restaurant.id, JSON.stringify(cart.items), confirmation.subtotal,
       confirmation.delivery_fee, confirmation.taxes, confirmation.total, confirmation.eta_minutes, user.address]
    );
    await client.query('UPDATE order_confirmations SET consumed_at=NOW() WHERE id=$1', [confirmation.id]);
    await client.query('DELETE FROM cart_items WHERE cart_id=$1', [cart.id]);
    await client.query('UPDATE carts SET restaurant_id=NULL,budget_cap=$2,budget_is_explicit=FALSE,version=version+1,updated_at=NOW() WHERE id=$1', [cart.id, user.default_budget]);
    await client.query('COMMIT');
    return {
      order_id: orderId,
      status: 'PLACED' as const,
      total: Number(confirmation.total),
      estimated_eta_minutes: Number(confirmation.eta_minutes),
      message: 'Order placed successfully.'
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const STATUS_STEPS: Array<{ afterSeconds: number; status: OrderStatus }> = [
  { afterSeconds: 0, status: 'PLACED' },
  { afterSeconds: 10, status: 'ACCEPTED' },
  { afterSeconds: 25, status: 'PREPARING' },
  { afterSeconds: 60, status: 'OUT_FOR_DELIVERY' },
  { afterSeconds: 120, status: 'DELIVERED' }
];

export async function trackOrder(userId: string, orderId: string) {
  const result = await pool.query<{
    id: string; status: OrderStatus; total: number; eta_minutes: number; created_at: Date;
    restaurant_id: string; restaurant_name: string;
  }>(
    `SELECT o.id,o.status,o.total,o.eta_minutes,o.created_at,o.restaurant_id,r.name AS restaurant_name
     FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.id=$1 AND o.user_id=$2`, [orderId, userId]
  );
  if (!result.rowCount) throw new Error('Order not found for this user.');
  const order = result.rows[0];
  let status = order.status;
  if (status !== 'CANCELLED') {
    const elapsed = (Date.now() - new Date(order.created_at).getTime()) / 1000;
    status = STATUS_STEPS.filter((step) => elapsed >= step.afterSeconds).at(-1)?.status ?? 'PLACED';
    if (status !== order.status) {
      await pool.query('UPDATE orders SET status=$2,updated_at=NOW() WHERE id=$1 AND user_id=$3', [orderId, status, userId]);
    }
  }
  return {
    order_id: order.id,
    restaurant: order.restaurant_name,
    status,
    total: Number(order.total),
    estimated_eta_minutes: Number(order.eta_minutes),
    created_at: order.created_at,
    simulator_note: 'Demo lifecycle advances by elapsed time: 0s PLACED, 10s ACCEPTED, 25s PREPARING, 60s OUT_FOR_DELIVERY, 120s DELIVERED.'
  };
}

export async function cancelOrder(userId: string, orderId: string) {
  const current = await trackOrder(userId, orderId);
  if (!['PLACED', 'ACCEPTED'].includes(current.status)) {
    throw new Error(`Order cannot be cancelled after it reaches ${current.status}.`);
  }
  await pool.query(`UPDATE orders SET status='CANCELLED',updated_at=NOW() WHERE id=$1 AND user_id=$2`, [orderId, userId]);
  return { order_id: orderId, status: 'CANCELLED' as const, message: 'Order cancelled.' };
}

export async function getOrderDetails(userId: string, orderId: string) {
  const status = await trackOrder(userId, orderId);
  const result = await pool.query('SELECT items_json,subtotal,delivery_fee,taxes,total,delivery_address FROM orders WHERE id=$1 AND user_id=$2', [orderId, userId]);
  return { ...status, ...result.rows[0] };
}

export function normalizeBudget(value: unknown, fallback = 500): number {
  const amount = safeNumber(value);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount) : fallback;
}
