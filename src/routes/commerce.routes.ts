import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import {
  addToCart, cancelOrder, clearCart, getCart, getMenu, getOrderDetails,
  placeOrder, previewOrder, removeCartItem, searchRestaurants, trackOrder, updateCartItem
} from '../services/commerce.service.js';

const router = Router();
router.use(requireAuth);

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

router.get('/restaurants', async (req, res, next) => {
  try {
    const options = {
      query: typeof req.query.query === 'string' ? req.query.query : undefined,
      cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
      city: typeof req.query.city === 'string' ? req.query.city : undefined,
      max_budget: optionalNumber(req.query.max_budget),
      max_eta_minutes: optionalNumber(req.query.max_eta_minutes),
      min_rating: optionalNumber(req.query.min_rating),
      spice_level: optionalNumber(req.query.spice_level),
      limit: optionalNumber(req.query.limit)
    };
    res.json({ restaurants: await searchRestaurants(req.userId!, options) });
  } catch (error) { next(error); }
});

router.get('/restaurants/:id/menu', async (req, res, next) => {
  try { res.json(await getMenu(req.userId!, req.params.id)); }
  catch (error) { next(error); }
});

router.get('/cart', async (req, res, next) => {
  try { res.json(await getCart(req.userId!)); }
  catch (error) { next(error); }
});

router.post('/cart/items', async (req, res, next) => {
  try {
    const parsed = z.object({
      dish_id: z.string().min(1),
      quantity: z.number().int().min(1).max(50).default(1),
      operation: z.enum(['add','set','remove']).default('add')
    }).strict().safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid cart item.', details: parsed.error.flatten() }); return; }
    res.status(200).json(await addToCart(req.userId!, parsed.data.dish_id, parsed.data.quantity, parsed.data.operation));
  } catch (error) { next(error); }
});

router.patch('/cart/items/:itemId', async (req, res, next) => {
  try {
    const parsed = z.object({ quantity: z.number().int().min(1).max(50) }).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Quantity must be an integer from 1 to 50.' }); return; }
    res.json(await updateCartItem(req.userId!, req.params.itemId, parsed.data.quantity));
  } catch (error) { next(error); }
});

router.delete('/cart/items/:itemId', async (req, res, next) => {
  try { res.json(await removeCartItem(req.userId!, req.params.itemId)); }
  catch (error) { next(error); }
});

router.delete('/cart', async (req, res, next) => {
  try { res.json(await clearCart(req.userId!)); }
  catch (error) { next(error); }
});

router.post('/orders/preview', async (req, res, next) => {
  try { res.json(await previewOrder(req.userId!)); }
  catch (error) { next(error); }
});

async function submitOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = z.object({
      confirmation_id: z.string().min(10),
      high_value_acknowledged: z.boolean().optional().default(false)
    }).strict().safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'confirmation_id is required.', details: parsed.error.flatten() }); return; }
    res.status(201).json(await placeOrder(req.userId!, parsed.data.confirmation_id, parsed.data.high_value_acknowledged));
  } catch (error) { next(error); }
}
router.post('/orders', submitOrder);
router.post('/orders/confirm', submitOrder);

router.get('/orders/:id', async (req, res, next) => {
  try { res.json(await getOrderDetails(req.userId!, req.params.id)); }
  catch (error) { next(error); }
});

router.get('/orders/:id/track', async (req, res, next) => {
  try { res.json(await trackOrder(req.userId!, req.params.id)); }
  catch (error) { next(error); }
});

router.post('/orders/:id/cancel', async (req, res, next) => {
  try { res.json(await cancelOrder(req.userId!, req.params.id)); }
  catch (error) { next(error); }
});

export default router;
