import type { NextFunction, Request, Response } from 'express';
import { verifyUserToken } from '../utils/auth.js';

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.header('authorization');
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Bearer token.' });
    return;
  }
  try {
    const claims = verifyUserToken(header.slice(7).trim());
    req.userId = claims.sub;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired Bearer token.' });
  }
}
