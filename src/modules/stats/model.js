import { getDb } from "../../config/db.js";
import { enrichListings, enrichOrders, findUserById, monthlyTrend } from "../../utils/helpers.js";

export const StatsModel = {
  async buyerStats(userId) {
    const db = await getDb();
    const [agg, me, recentOrdersRaw, recentReviews] = await Promise.all([
      db.collection("orders").aggregate([
        { $match: { buyerId: userId } },
        { $group: { _id: null, totalOrders: { $sum: 1 }, totalSpent: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } }, delivered: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } } } },
      ]).toArray(),
      findUserById(db, userId),
      db.collection("orders").find({ buyerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
      db.collection("reviews").find({ reviewerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);
    return {
      agg: agg[0] || {},
      wishlistCount: (me?.wishlist || []).length,
      recentOrders: await enrichOrders(db, recentOrdersRaw),
      recentReviews: recentReviews.map((r) => ({ ...r, _id: String(r._id) })),
    };
  },
  async sellerStats(sellerId) {
    const db = await getDb();
    const [byStatus, salesAgg, trend, topListings] = await Promise.all([
      db.collection("listings").aggregate([
        { $match: { sellerId } },
        { $group: { _id: "$status", n: { $sum: 1 } } },
      ]).toArray(),
      db.collection("orders").aggregate([
        { $match: { sellerId } },
        { $group: { _id: null, totalOrders: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } }, pendingShipments: { $sum: { $cond: [{ $eq: ["$status", "confirmed"] }, 1, 0] } } } },
      ]).toArray(),
      monthlyTrend(db.collection("orders"), { sellerId, paymentStatus: "paid" }),
      db.collection("listings").find({ sellerId }).sort({ views: -1 }).limit(5).toArray(),
    ]);
    return { byStatus, salesAgg: salesAgg[0] || {}, trend, topListings: await enrichListings(db, topListings) };
  },
  async adminStats() {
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
        { $group: { _id: "$categoryId", n: { $sum: 1 } } },
        { $sort: { n: -1 } }, { $limit: 6 },
      ]).toArray(),
    ]);
    const cats = await db.collection("categories").find({}).toArray();
    const catName = new Map(cats.map((c) => [String(c._id), c.name]));
    return { usersByRole, listingsByStatus, appsByStatus, orderAgg: orderAgg[0] || {}, revenueTrend, orderTrend, listingTrend, popularCats, catName };
  },
};
