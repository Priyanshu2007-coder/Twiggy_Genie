import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { handleGenieChat } from '../agent/agent.js';

const router = Router();
router.use(requireAuth);
const messageSchema = z.array(z.object({
  role: z.enum(['user','assistant']),
  content: z.string().max(8000)
})).min(1).max(30);

router.post('/', async (req, res) => {
  const parsed = z.object({ messages: messageSchema }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'messages must contain recent user/assistant turns.', details: parsed.error.flatten() });
    return;
  }
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  try {
    await handleGenieChat(req.userId!, parsed.data.messages, res);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Genie could not process that request.';
    res.write(`event: agent_error\ndata: ${JSON.stringify({ message })}\n\n`);
  } finally {
    res.end();
  }
});
export default router;
