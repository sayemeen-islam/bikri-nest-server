import { createRemoteJWKSet, jwtVerify } from "jose";
import { getDb } from "./db.js";
import { bad, findUserById, normalizeUser, uidStr } from "./helpers.js";

/**
 * Better Auth JWT verification (preserved PizzaHub pattern) + role middleware.
 * Tokens are verified with Jose against the web app's JWKS endpoint
 * (issuer = audience = CLIENT_URL). Identity/role always come from the
 * verified token + MongoDB user record — never from request bodies.
 * 401 = unauthenticated, 403 = authenticated without permission (or banned).
 */
export function createAuth(CLIENT_URL) {
  const JWKS = createRemoteJWKSet(new URL(`${CLIENT_URL}/api/auth/jwks`));

  async function verifyToken(req, res, next) {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return bad(res, 401, "Unauthorized: token missing");
    let payload;
    try {
      ({ payload } = await jwtVerify(token, JWKS, { issuer: CLIENT_URL, audience: CLIENT_URL }));
    } catch {
      return bad(res, 401, "Unauthorized: invalid or expired token");
    }
    try {
      const db = await getDb();
      const user = await findUserById(db, payload.sub);
      if (!user) return bad(res, 401, "Unauthorized: user not found");
      if (user.isBanned || user.isBlocked) return bad(res, 403, "Forbidden: account is banned");
      req.user = normalizeUser(user);
      req.dbUserId = uidStr(user);
      next();
    } catch (e) {
      console.error(e);
      bad(res, 500, "Server error during authentication");
    }
  }

  const requireRole = (...roles) => (req, res, next) =>
    roles.includes(req.user?.role) ? next() : bad(res, 403, "Forbidden: insufficient role");
  const verifyAdmin = requireRole("admin");
  const verifyUser = requireRole("user", "seller"); // buyer-capable (sellers can buy)
  const verifySeller = requireRole("seller");
  const verifyApprovedSeller = (req, res, next) => {
    if (req.user?.role !== "seller") return bad(res, 403, "Forbidden: sellers only");
    if (req.user?.sellerStatus !== "approved") return bad(res, 403, "Forbidden: seller application not approved yet");
    next();
  };

  return { JWKS, verifyToken, verifyAdmin, verifyUser, verifySeller, verifyApprovedSeller };
}
