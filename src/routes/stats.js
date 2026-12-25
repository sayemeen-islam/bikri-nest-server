import { getDb } from "../db.js";
import { findUserById, enrichOrders, enrichListings, monthlyTrend } from "../helpers.js";

export function registerStats(app, { verifyToken, verifyUser, verifyApprovedSeller, verifyAdmin }) {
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
}
