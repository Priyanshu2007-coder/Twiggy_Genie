import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from '../config/db.js';
import { issueUserToken } from '../utils/auth.js';
import { createUserCart } from '../services/commerce.service.js';

const router = Router();
const profileSchema = z.object({
  city: z.string().min(2).max(80),
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
  allergens: z.array(z.string().min(1).max(60)).max(20).default([]),
  budget: z.number().int().min(0).max(100000).default(500),
  address: z.string().max(300).optional().default(''),
  delivery_lat: z.number().min(-90).max(90).optional(),
  delivery_lng: z.number().min(-180).max(180).optional()
});
const cityFallbacks: Record<string, [number, number]> = {
  Bengaluru: [12.9716, 77.5946], Mumbai: [19.076, 72.8777], Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867], Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567]
};

async function cityCoordinates(city: string): Promise<[number, number]> {
  const result = await pool.query<{ lat: number | null; lng: number | null }>(
    'SELECT AVG(lat) AS lat,AVG(lng) AS lng FROM restaurants WHERE city=$1', [city]
  );
  const row = result.rows[0];
  if (row?.lat != null && row.lng != null) return [Number(row.lat), Number(row.lng)];
  const fallback = cityFallbacks[city];
  if (!fallback) throw new Error(`Unsupported city: ${city}`);
  return fallback;
}

router.post('/auth/signup', async (req, res, next) => {
  try {
    const parsed = z.object({ name: z.string().min(1).max(100), email: z.string().email(), password: z.string().min(8).max(128) }).and(profileSchema).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid signup details.', details: parsed.error.flatten() }); return; }
    const input = parsed.data;
    const [lat, lng] = input.delivery_lat != null && input.delivery_lng != null
      ? [input.delivery_lat, input.delivery_lng] : await cityCoordinates(input.city);
    const passwordHash = await bcrypt.hash(input.password, 12);
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO users (email,password_hash,name,address,city,diet,allergens,default_budget,delivery_lat,delivery_lng)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [input.email.toLowerCase(), passwordHash, input.name, input.address, input.city, input.diet,
       input.allergens, input.budget, lat, lng]
    );
    const userId = inserted.rows[0].id;
    await createUserCart(userId, input.budget);
    res.status(201).json({ token: issueUserToken(userId), user: { id: userId, name: input.name, email: input.email, city: input.city, diet: input.diet } });
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error && (error as { code: string }).code === '23505') {
      res.status(409).json({ error: 'An account with this email already exists.' }); return;
    }
    next(error);
  }
});

router.post('/auth/login', async (req, res, next) => {
  try {
    const parsed = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Email and password are required.' }); return; }
    const result = await pool.query<{ id: string; email: string; name: string | null; password_hash: string }>(
      'SELECT id,email,name,password_hash FROM users WHERE email=$1', [parsed.data.email.toLowerCase()]
    );
    const account = result.rows[0];
    if (!account || !account.password_hash || !(await bcrypt.compare(parsed.data.password, account.password_hash))) {
      res.status(401).json({ error: 'Invalid email or password.' }); return;
    }
    res.json({ token: issueUserToken(account.id), user: { id: account.id, email: account.email, name: account.name } });
  } catch (error) { next(error); }
});

/** Exact contract required by the evaluator: create a fresh profile and return { token }. */

router.post('/eval/token', async (req, res, next) => {
  try {
    const parsed = z.object({
      diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
      allergens: z.array(z.string().min(1).max(60)).max(20).default([]),
      city: z.string().min(2).max(80),
      budget: z.number().int().min(0).max(100000).optional()
    }).strict().safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid evaluation profile.',
        details: parsed.error.flatten()
      });
      return;
    }

    const input = parsed.data;
    const budget = input.budget ?? 500;
    const budgetIsExplicit = input.budget !== undefined;

    const [lat, lng] = await cityCoordinates(input.city);
    const email = `eval-${randomUUID()}@twiggy.invalid`;

    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO users (email,name,city,diet,allergens,default_budget,delivery_lat,delivery_lng)
       VALUES ($1,'Evaluation User',$2,$3,$4,$5,$6,$7) RETURNING id`,
      [email, input.city, input.diet, input.allergens, budget, lat, lng]
    );

    await createUserCart(
      inserted.rows[0].id,
      budget,
      budgetIsExplicit
    );

    res.status(201).json({
      token: issueUserToken(inserted.rows[0].id)
    });
  } catch (error) {
    next(error);
  }
});

export default router;
