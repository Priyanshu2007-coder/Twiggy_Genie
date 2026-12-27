import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id,email,name,address,city,diet,allergens,default_budget,delivery_lat,delivery_lng
       FROM users WHERE id=$1`, [req.userId]
    );
    if (!result.rowCount) { res.status(404).json({ error: 'User not found.' }); return; }
    res.json(result.rows[0]);
  } catch (error) { next(error); }
});

router.patch('/', async (req, res, next) => {
  try {
    const schema = z.object({
      name: z.string().min(1).max(100).optional(),
      address: z.string().max(300).optional(),
      city: z.string().min(2).max(80).optional(),
      diet: z.enum(['veg','jain','eggetarian','nonveg']).optional(),
      allergens: z.array(z.string().min(1).max(60)).max(20).optional(),
      default_budget: z.number().int().min(0).max(100000).optional(),
      delivery_lat: z.number().min(-90).max(90).optional(),
      delivery_lng: z.number().min(-180).max(180).optional()
    }).strict().refine((value) => Object.keys(value).length > 0, 'Provide at least one field.');
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid profile update.', details: parsed.error.flatten() }); return; }
    const entries = Object.entries(parsed.data);
    const setters = entries.map(([key], index) => `${key}=$${index + 2}`);
    const values = entries.map(([, value]) => value);
    const result = await pool.query(
      `UPDATE users SET ${setters.join(',')} WHERE id=$1
       RETURNING id,email,name,address,city,diet,allergens,default_budget,delivery_lat,delivery_lng`,
      [req.userId, ...values]
    );
    res.json(result.rows[0]);
  } catch (error) { next(error); }
});
export default router;
