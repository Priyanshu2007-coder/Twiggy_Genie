import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './config/db.js';
import authRoutes from './routes/auth.routes.js';
import profileRoutes from './routes/profile.routes.js';
import commerceRoutes from './routes/commerce.routes.js';
import chatRoutes from './routes/chat.routes.js';
import { mcpApp } from './mcp/server.js';

const app = express();
const here = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(process.cwd(), 'web/dist');
const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';

app.disable('x-powered-by');
app.use(cors({
  origin: process.env.NODE_ENV === 'production' ? frontendOrigin : true,
  credentials: true,
  allowedHeaders: ['Content-Type', 'Authorization', 'mcp-protocol-version', 'mcp-session-id'],
  methods: ['GET','POST','PATCH','DELETE','OPTIONS']
}));
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', service: 'twiggy-genie', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'degraded', service: 'twiggy-genie', database: 'unavailable' });
  }
});

app.use('/api', authRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api', commerceRoutes);
app.use('/api/chat', chatRoutes);

// Remote MCP endpoint, mounted in the same process so the public contract is /mcp.
app.use(mcpApp);

// Production frontend is served by the same service; local development uses Vite on :5173.
app.use(express.static(webDist));
app.get(/.*/, (_req, res, next) => {
  res.sendFile(path.join(webDist, 'index.html'), (error) => {
    if (error) next();
  });
});

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = error instanceof Error ? error.message : 'Unexpected server error.';
  const status = /not found/i.test(message) ? 404
    : /invalid|must be|requires|closed|expired|already|cannot|changed|empty|does not satisfy|conflicts/i.test(message) ? 400
    : 500;
  if (status === 500) console.error('API error:', error);
  res.status(status).json({ error: message });
});

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const server = app.listen(port, host, () => {
  console.log(`Twiggy Genie listening at http://${host}:${port}`);
  console.log(`MCP Streamable HTTP endpoint: ${process.env.PUBLIC_BASE_URL || `http://localhost:${port}`}/mcp`);
});

async function shutdown(signal: string) {
  console.log(`${signal} received. Closing server...`);
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
