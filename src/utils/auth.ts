import jwt, { type JwtPayload } from 'jsonwebtoken';

const ISSUER = 'twiggy-genie';

function secret(): string {
  const value = process.env.JWT_SECRET;
  if (!value || value.length < 32) {
    throw new Error('JWT_SECRET must be set to a random string of at least 32 characters.');
  }
  return value;
}

export function baseUrl(): string {
  const configured = process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
  return configured.replace(/\/$/, '');
}

export function mcpResourceUrl(): URL {
  return new URL(`${baseUrl()}/mcp`);
}

export function issueUserToken(userId: string): string {
  return jwt.sign(
    { scope: 'mcp', aud: mcpResourceUrl().toString() },
    secret(),
    { subject: userId, issuer: ISSUER, expiresIn: '12h' }
  );
}

export function verifyUserToken(token: string): JwtPayload & { sub: string; exp: number } {
  const verified = jwt.verify(token, secret(), {
    issuer: ISSUER,
    audience: mcpResourceUrl().toString()
  });
  if (typeof verified === 'string' || !verified.sub || !verified.exp) {
    throw new Error('Invalid or expired bearer token.');
  }
  return verified as JwtPayload & { sub: string; exp: number };
}
