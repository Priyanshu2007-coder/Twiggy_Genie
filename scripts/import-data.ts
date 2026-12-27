import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';

interface RestaurantInput {
  id: string; name: string; city: string; cuisine: string; description?: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
interface DishInput {
  id: string; restaurant_id: string; name: string; veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean; spice_level: number; allergens?: string[] | null;
  price: number; prep_minutes: number; rating: number;
}
const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '../data/raw');

async function loadJson<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(path.join(dataDir, name), 'utf8')) as T;
}

const restaurants = await loadJson<RestaurantInput[]>('restaurants.json');
const dishes = await loadJson<DishInput[]>('dishes.json');
if (restaurants.length !== 120 || dishes.length !== 3000) {
  throw new Error(`Dataset count mismatch: found ${restaurants.length} restaurants and ${dishes.length} dishes.`);
}

const restaurantIds = new Set(restaurants.map((restaurant) => restaurant.id));
const orphanDishes = dishes.filter((dish) => !restaurantIds.has(dish.restaurant_id));
if (orphanDishes.length) {
  throw new Error(`Dataset contains ${orphanDishes.length} dishes referencing missing restaurants.`);
}

const normalizedDishes = dishes.map((dish) => ({
  ...dish,
  allergens_known: Array.isArray(dish.allergens),
  allergens: Array.isArray(dish.allergens) ? dish.allergens : []
}));

const client = await pool.connect();
try {
  await client.query('BEGIN');

  // Bulk upserts make the import fast and repeatable without deleting live carts,
  // user accounts or orders when the seed command is run more than once.
  await client.query(
    `INSERT INTO restaurants
       (id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band)
     SELECT id,name,city,cuisine,COALESCE(description,''),lat,lng,rating,open_hours,is_open,price_band
     FROM jsonb_to_recordset($1::jsonb) AS x(
       id text,name text,city text,cuisine text,description text,lat double precision,
       lng double precision,rating double precision,open_hours text,is_open boolean,price_band integer
     )
     ON CONFLICT (id) DO UPDATE SET
       name=EXCLUDED.name,city=EXCLUDED.city,cuisine=EXCLUDED.cuisine,
       description=EXCLUDED.description,lat=EXCLUDED.lat,lng=EXCLUDED.lng,
       rating=EXCLUDED.rating,open_hours=EXCLUDED.open_hours,
       is_open=EXCLUDED.is_open,price_band=EXCLUDED.price_band`,
    [JSON.stringify(restaurants)]
  );

  await client.query(
    `INSERT INTO dishes
       (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,allergens_known,price,prep_minutes,rating)
     SELECT id,restaurant_id,name,veg_type,jain_friendly,spice_level,COALESCE(allergens,'{}'),allergens_known,
            price,prep_minutes,rating
     FROM jsonb_to_recordset($1::jsonb) AS x(
       id text,restaurant_id text,name text,veg_type text,jain_friendly boolean,
       spice_level integer,allergens text[],allergens_known boolean,price integer,
       prep_minutes integer,rating double precision
     )
     ON CONFLICT (id) DO UPDATE SET
       restaurant_id=EXCLUDED.restaurant_id,name=EXCLUDED.name,veg_type=EXCLUDED.veg_type,
       jain_friendly=EXCLUDED.jain_friendly,spice_level=EXCLUDED.spice_level,
       allergens=EXCLUDED.allergens,allergens_known=EXCLUDED.allergens_known,
       price=EXCLUDED.price,prep_minutes=EXCLUDED.prep_minutes,rating=EXCLUDED.rating`,
    [JSON.stringify(normalizedDishes)]
  );

  const counts = await client.query<{ restaurants: number; dishes: number; orphan_dishes: number }>(
    `SELECT (SELECT COUNT(*)::int FROM restaurants) AS restaurants,
            (SELECT COUNT(*)::int FROM dishes) AS dishes,
            (SELECT COUNT(*)::int FROM dishes d LEFT JOIN restaurants r ON r.id=d.restaurant_id WHERE r.id IS NULL)::int AS orphan_dishes`
  );
  if (counts.rows[0].restaurants < 120 || counts.rows[0].dishes < 3000 || counts.rows[0].orphan_dishes !== 0) {
    throw new Error(`Post-import verification failed: ${JSON.stringify(counts.rows[0])}`);
  }
  await client.query('COMMIT');
  console.log('Dataset imported and verified:', counts.rows[0]);
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Dataset import rolled back:', error);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
