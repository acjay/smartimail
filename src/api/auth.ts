import { createRemoteJWKSet, jwtVerify } from "jose";
import type { MiddlewareHandler } from "hono";
import type { Env } from "../env";

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/**
 * Verifies the Cloudflare Access JWT on every request. Access should also be
 * enforced at the edge; this is defense in depth so the Worker never serves
 * mailbox data if Access is misconfigured. Fails closed.
 */
export const requireAccess: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const env = c.env;
  if (env.DEV_ALLOW_UNAUTHENTICATED === "true") return next();

  const team = env.ACCESS_TEAM_DOMAIN;
  const aud = env.ACCESS_AUD;
  if (!team || !aud) return c.json({ error: "Cloudflare Access is not configured" }, 500);

  const token = c.req.header("Cf-Access-Jwt-Assertion");
  if (!token) return c.json({ error: "unauthorized" }, 401);

  const issuer = `https://${team}`;
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    jwksCache.set(issuer, jwks);
  }
  try {
    await jwtVerify(token, jwks, { issuer, audience: aud });
  } catch {
    return c.json({ error: "unauthorized" }, 401);
  }
  return next();
};

/** Rejects cross-site form posts: browsers send Origin on POST. */
export const requireSameOrigin: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD") return next();
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "cross-origin request" }, 403);
  return next();
};
