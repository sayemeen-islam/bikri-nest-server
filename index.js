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

// ---------- Reviews ----------
app.post("/api/reviews", verifyToken, verifyUser, async (req, res) => {
  try {
    const { orderId, rating, comment } = req.body;
    if (!orderId || !oid(orderId)) return bad(res, 400, "Valid orderId is required");
    const r = Number(rating);
    if (!Number.isInteger(r) || r < 1 || r > 5) return bad(res, 400, "Rating must be between 1 and 5");
    if (!comment?.trim() || comment.trim().length < 3 || comment.trim().length > 1000) return bad(res, 400, "Comment must be 3-1000 characters");
    const db = await getDb();
    const order = await db.collection("orders").findOne({ _id: oid(orderId) });
    if (!order) return bad(res, 404, "Order not found");
    if (String(order.buyerId) !== req.dbUserId) return bad(res, 403, "Forbidden: only the buyer can review this order");
    if (order.status !== "delivered" || order.paymentStatus !== "paid") return bad(res, 400, "Only delivered paid orders can be reviewed");
    const doc = {
      orderId: String(order._id), reviewerId: req.dbUserId, sellerId: String(order.sellerId),
      listingId: String(order.listingId), rating: r, comment: comment.trim(), createdAt: new Date(),
    };
    try {
      const { insertedId } = await db.collection("reviews").insertOne(doc);
      res.status(201).json({ success: true, data: { ...doc, _id: String(insertedId) } });
    } catch (e) {
      if (e?.code === 11000) return bad(res, 409, "You have already reviewed this order");
      throw e;
    }
  } catch (e) { console.error(e); bad(res, 500, "Failed to submit review"); }
});
app.get("/api/reviews/my", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  const reviews = await db.collection("reviews").find({ reviewerId: req.dbUserId }).sort({ createdAt: -1 }).toArray();
  const sellers = await usersById(db, reviews.map((r) => r.sellerId));
  const listings = await db.collection("listings").find({ _id: { $in: reviews.map((r) => oid(r.listingId)).filter(Boolean) } }).toArray();
  const lm = new Map(listings.map((l) => [String(l._id), l]));
  res.json({ success: true, data: reviews.map((r) => ({
    ...r, _id: String(r._id),
    seller: sellers.get(String(r.sellerId)) || null,
    listing: lm.get(String(r.listingId)) ? { _id: String(r.listingId), title: lm.get(String(r.listingId)).title, images: lm.get(String(r.listingId)).images } : null,
  })) });
});
app.get("/api/reviews/seller/:sellerId", async (req, res) => {
  const db = await getDb();
  const sellerId = String(req.params.sellerId);
  const reviews = await db.collection("reviews").find({ sellerId }).sort({ createdAt: -1 }).limit(50).toArray();
  const reviewers = await usersById(db, reviews.map((r) => r.reviewerId));
  const summary = reviews.length
    ? { rating: Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) * 10) / 10, reviewCount: reviews.length }
    : { rating: 0, reviewCount: 0 };
  res.json({ success: true, data: reviews.map((r) => ({ ...r, _id: String(r._id), reviewer: reviewers.get(String(r.reviewerId)) || null })), summary });
});
app.get("/api/admin/reviews", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const { search = "" } = req.query;
  let reviews = await db.collection("reviews").find({}).sort({ createdAt: -1 }).limit(200).toArray();
  const people = await usersById(db, [...reviews.map((r) => r.reviewerId), ...reviews.map((r) => r.sellerId)]);
  let data = reviews.map((r) => ({
    ...r, _id: String(r._id),
    reviewer: people.get(String(r.reviewerId)) || null, seller: people.get(String(r.sellerId)) || null,
  }));
  if (search) {
    const s = search.toLowerCase();
    data = data.filter((r) => r.comment.toLowerCase().includes(s) || (r.reviewer?.name || "").toLowerCase().includes(s) || (r.reviewer?.email || "").toLowerCase().includes(s));
  }
  res.json({ success: true, data });
});
app.delete("/api/admin/reviews/:id", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const r = await db.collection("reviews").deleteOne({ _id: oid(req.params.id) || req.params.id });
  if (!r.deletedCount) return bad(res, 404, "Review not found");
  res.json({ success: true, message: "Review removed" });
});

// ---------- Stats: MongoDB aggregation ----------
app.get("/api/stats/user", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  const [agg, me, recentOrdersRaw, recentReviews] = await Promise.all([
    db.collection("orders").aggregate([
      { $match: { buyerId: req.dbUserId } },
      { $group: { _id: null, totalOrders: { $sum: 1 }, totalSpent: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } }, delivered: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } } } },
    ]).toArray(),
    findUserById(db, req.dbUserId),
    db.collection("orders").find({ buyerId: req.dbUserId }).sort({ createdAt: -1 }).limit(5).toArray(),
    db.collection("reviews").find({ reviewerId: req.dbUserId }).sort({ createdAt: -1 }).limit(5).toArray(),
  ]);
  res.json({ success: true, data: {
    totalOrders: agg[0]?.totalOrders || 0, totalSpent: agg[0]?.totalSpent || 0, deliveredOrders: agg[0]?.delivered || 0,
    wishlistCount: (me?.wishlist || []).length,
    recentOrders: await enrichOrders(db, recentOrdersRaw),
    recentReviews: recentReviews.map((r) => ({ ...r, _id: String(r._id) })),
  }});
});
app.get("/api/stats/seller", verifyToken, verifyApprovedSeller, async (req, res) => {
  const db = await getDb();
  const [byStatus, salesAgg, trend, topListings] = await Promise.all([
    db.collection("listings").aggregate([
      { $match: { sellerId: req.dbUserId } },
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ]).toArray(),
    db.collection("orders").aggregate([
      { $match: { sellerId: req.dbUserId } },
      { $group: { _id: null, totalOrders: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } }, pendingShipments: { $sum: { $cond: [{ $eq: ["$status", "confirmed"] }, 1, 0] } } } },
    ]).toArray(),
    monthlyTrend(db.collection("orders"), { sellerId: req.dbUserId, paymentStatus: "paid" }),
    db.collection("listings").find({ sellerId: req.dbUserId }).sort({ views: -1 }).limit(5).toArray(),
  ]);
  const counts = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
  const totalListings = byStatus.reduce((s, r) => s + r.n, 0);
  res.json({ success: true, data: {
    totalListings,
    activeListings: (counts.approved || 0) + (counts.active || 0),
    pendingListings: counts.pending || 0,
    soldListings: counts.sold || 0,
    rejectedListings: counts.rejected || 0,
    totalOrders: salesAgg[0]?.totalOrders || 0,
    totalRevenue: salesAgg[0]?.revenue || 0,
    pendingShipments: salesAgg[0]?.pendingShipments || 0,
    monthlySales: trend,
    topListings: await enrichListings(db, topListings),
  }});
});
app.get("/api/stats/admin", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const [usersByRole, listingsByStatus, appsByStatus, orderAgg, revenueTrend, orderTrend, listingTrend, popularCats] = await Promise.all([
    db.collection("user").aggregate([{ $group: { _id: { $ifNull: ["$role", "user"] }, n: { $sum: 1 } } }]).toArray(),
    db.collection("listings").aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]).toArray(),
    db.collection("sellerApplications").aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]).toArray(),
    db.collection("orders").aggregate([
      { $group: { _id: null, totalOrders: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } } } },
    ]).toArray(),
    monthlyTrend(db.collection("payments"), { status: "paid" }),
    monthlyTrend(db.collection("orders"), {}),
    monthlyTrend(db.collection("listings"), {}),
    db.collection("listings").aggregate([
      { $lookup: { from: "categories", localField: "categoryId", foreignField: "_id", as: "cat" } },
      { $group: { _id: "$categoryId", n: { $sum: 1 } } },
      { $sort: { n: -1 } }, { $limit: 6 },
    ]).toArray(),
  ]);
  // categoryId is stored as string while categories._id is ObjectId: resolve names by string map.
  const cats = await db.collection("categories").find({}).toArray();
  const catName = new Map(cats.map((c) => [String(c._id), c.name]));
  const roleCounts = { user: 0, seller: 0, vendor: 0, customer: 0, admin: 0 };
  usersByRole.forEach((r) => { roleCounts[r._id] = r.n; });
  const listingCounts = Object.fromEntries(listingsByStatus.map((r) => [r._id, r.n]));
  const appCounts = Object.fromEntries(appsByStatus.map((r) => [r._id, r.n]));
  res.json({ success: true, data: {
    totalUsers: usersByRole.reduce((s, r) => s + r.n, 0),
    totalSellers: (roleCounts.seller || 0) + (roleCounts.vendor || 0),
    totalBuyers: (roleCounts.user || 0) + (roleCounts.customer || 0),
    totalAdmins: roleCounts.admin || 0,
    pendingSellers: appCounts.pending || 0,
    sellerApplications: appCounts,
    totalListings: listingsByStatus.reduce((s, r) => s + r.n, 0),
    activeListings: (listingCounts.approved || 0) + (listingCounts.active || 0),
    pendingListings: listingCounts.pending || 0,
    soldListings: listingCounts.sold || 0,
    listingsByStatus: listingCounts,
    totalOrders: orderAgg[0]?.totalOrders || 0,
    totalRevenue: orderAgg[0]?.revenue || 0,
    monthlyRevenue: revenueTrend,
    monthlyOrders: orderTrend,
    monthlyListings: listingTrend,
    popularCategories: popularCats.map((c) => ({ categoryId: String(c._id), name: catName.get(String(c._id)) || "Unknown", listings: c.n })),
  }});
});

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
