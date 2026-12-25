import express from "express";
import cors from "cors";
import "dotenv/config";
import { jwtVerify } from "jose";
import Stripe from "stripe";
import { createAuth } from "./src/auth.js";
import { registerUsers } from "./src/routes/users.js";
import { registerCategories } from "./src/routes/categories.js";
import { registerSellerApplications } from "./src/routes/applications.js";
import { registerListings } from "./src/routes/listings.js";
import { registerWishlist } from "./src/routes/wishlist.js";
import { registerOrders } from "./src/routes/orders.js";
import { registerPayments } from "./src/routes/payments.js";
import { registerReviews } from "./src/routes/reviews.js";
import { registerStats } from "./src/routes/stats.js";
import { getDb, connectToMongoDB } from "./src/db.js";
import {
  CONDITIONS, LISTING_STATUSES, oid, uidStr, bad, escRe, isPublicListing,
  normalizeRole, normalizeUser, findUserById, usersById, enrichListings,
  enrichOrders, expireReservations, pageMeta, monthlyTrend,
} from "./src/helpers.js";

const app = express();
const port = process.env.PORT || 8000;
const CLIENT_URL = ((process.env.CLIENT_URL || "http://localhost:3000").startsWith("http")
  ? process.env.CLIENT_URL
  : `http://${process.env.CLIENT_URL}`
).replace(/\/$/, "");
const STRIPE_CURRENCY = (process.env.STRIPE_CURRENCY || "usd").toLowerCase();
const RESERVATION_MS = 30 * 60 * 1000;

app.use(cors({ origin: CLIENT_URL, credentials: true }));
app.use(express.json());

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const { JWKS, verifyToken, verifyAdmin, verifyUser, verifySeller, verifyApprovedSeller } = createAuth(CLIENT_URL);

// ---------- Health ----------
app.get("/", (req, res) => res.json({ success: true, message: "BikriNest API running" }));
app.get("/api/health", (req, res) => res.json({ success: true, message: "BikriNest API running" }));

registerUsers(app, { verifyToken });

registerCategories(app, { verifyToken, verifyAdmin });

registerSellerApplications(app, { verifyToken, verifyAdmin });

registerListings(app, { verifyToken, verifySeller, verifyApprovedSeller, verifyAdmin, JWKS, CLIENT_URL });

registerWishlist(app, { verifyToken, verifyUser });

registerOrders(app, { verifyToken, verifyUser, verifySeller, verifyAdmin });

registerPayments(app, { verifyToken, verifyUser, verifyAdmin, stripe, CLIENT_URL, STRIPE_CURRENCY, RESERVATION_MS });

registerReviews(app, { verifyToken, verifyUser, verifyAdmin });

registerStats(app, { verifyToken, verifyUser, verifyApprovedSeller, verifyAdmin });

// ---------- Admin users ----------
app.get("/api/admin/users", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const { search = "", role = "" } = req.query;
  const q = {};
  if (role) q.role = role === "user" ? { $in: ["user", "customer", null] } : role === "seller" ? { $in: ["seller", "vendor"] } : role;
  if (search) q.$or = [{ name: { $regex: escRe(search), $options: "i" } }, { email: { $regex: escRe(search), $options: "i" } }];
  const users = await db.collection("user").find(q).sort({ createdAt: -1 }).limit(200).toArray();
  res.json({ success: true, data: users.map(normalizeUser) });
});
app.patch("/api/admin/users/:id", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const target = await findUserById(db, req.params.id);
  if (!target) return bad(res, 404, "User not found");
  const targetId = uidStr(target);
  if (targetId === req.dbUserId && req.body.isBanned === true) return bad(res, 400, "You cannot ban your own account");
  if (targetId === req.dbUserId && req.body.role && req.body.role !== "admin") return bad(res, 400, "You cannot demote your own admin account");
  const set = { updatedAt: new Date() };
  if (typeof req.body.isBanned === "boolean") { set.isBanned = req.body.isBanned; set.isBlocked = req.body.isBanned; }
  if (req.body.role !== undefined) {
    if (!["admin", "user", "seller"].includes(req.body.role)) return bad(res, 400, "Invalid role");
    set.role = req.body.role;
    if (req.body.role === "seller" && !req.body.sellerStatus) set.sellerStatus = "approved";
    if (req.body.role === "user" && !req.body.sellerStatus) set.sellerStatus = null;
  }
  if (req.body.sellerStatus !== undefined) {
    if (![null, "pending", "approved", "rejected"].includes(req.body.sellerStatus)) return bad(res, 400, "Invalid sellerStatus");
    set.sellerStatus = req.body.sellerStatus;
  }
  await db.collection("user").updateOne({ _id: target._id }, { $set: set });
  res.json({ success: true, data: normalizeUser(await findUserById(db, targetId)) });
});

app.use((req, res) => bad(res, 404, "Route not found"));
app.use((err, req, res, next) => { console.error(err); bad(res, 500, "Server error"); });

connectToMongoDB().catch((e) => console.error("Mongo connect failed:", e.message));
if (process.env.VERCEL !== "1") {
  app.listen(port, () => console.log(`Server is running on port ${port}`));
}
export default app;
