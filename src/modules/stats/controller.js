import { normalizeRole } from "../../utils/helpers.js";
import { StatsModel } from "./model.js";

export function createStatsController() {
  return {
    async buyer(req, res) {
      const { agg, wishlistCount, recentOrders, recentReviews } = await StatsModel.buyerStats(req.dbUserId);
      res.json({ success: true, data: {
        totalOrders: agg.totalOrders || 0, totalSpent: agg.totalSpent || 0, deliveredOrders: agg.delivered || 0,
        wishlistCount, recentOrders, recentReviews,
      }});
    },
    async seller(req, res) {
      const { byStatus, salesAgg, trend, topListings } = await StatsModel.sellerStats(req.dbUserId);
      const counts = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
      res.json({ success: true, data: {
        totalListings: byStatus.reduce((s, r) => s + r.n, 0),
        activeListings: (counts.approved || 0) + (counts.active || 0),
        pendingListings: counts.pending || 0,
        soldListings: counts.sold || 0,
        rejectedListings: counts.rejected || 0,
        totalOrders: salesAgg.totalOrders || 0,
        totalRevenue: salesAgg.revenue || 0,
        pendingShipments: salesAgg.pendingShipments || 0,
        monthlySales: trend,
        topListings,
      }});
    },
    async admin(req, res) {
      const s = await StatsModel.adminStats();
      const listingCounts = Object.fromEntries(s.listingsByStatus.map((r) => [r._id, r.n]));
      const appCounts = Object.fromEntries(s.appsByStatus.map((r) => [r._id, r.n]));
      let totalSellers = 0, totalBuyers = 0, totalAdmins = 0;
      s.usersByRole.forEach((r) => {
        const role = normalizeRole(r._id);
        if (role === "seller") totalSellers += r.n;
        else if (role === "admin") totalAdmins += r.n;
        else totalBuyers += r.n;
      });
      res.json({ success: true, data: {
        totalUsers: s.usersByRole.reduce((sum, r) => sum + r.n, 0),
        totalSellers, totalBuyers, totalAdmins,
        pendingSellers: appCounts.pending || 0,
        sellerApplications: appCounts,
        totalListings: s.listingsByStatus.reduce((sum, r) => sum + r.n, 0),
        activeListings: (listingCounts.approved || 0) + (listingCounts.active || 0),
        pendingListings: listingCounts.pending || 0,
        soldListings: listingCounts.sold || 0,
        listingsByStatus: listingCounts,
        totalOrders: s.orderAgg.totalOrders || 0,
        totalRevenue: s.orderAgg.revenue || 0,
        monthlyRevenue: s.revenueTrend,
        monthlyOrders: s.orderTrend,
        monthlyListings: s.listingTrend,
        popularCategories: s.popularCats.map((c) => ({ categoryId: String(c._id), name: s.catName.get(String(c._id)) || "Unknown", listings: c.n })),
      }});
    },
  };
}
