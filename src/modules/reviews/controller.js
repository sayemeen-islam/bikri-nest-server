import { bad, oid } from "../../utils/helpers.js";
import { ReviewModel } from "./model.js";

export function createReviewsController() {
  return {
    async create(req, res) {
      try {
        const { orderId, rating, comment } = req.body;
        if (!orderId || !oid(orderId)) return bad(res, 400, "Valid orderId is required");
        const r = Number(rating);
        if (!Number.isInteger(r) || r < 1 || r > 5) return bad(res, 400, "Rating must be between 1 and 5");
        if (!comment?.trim() || comment.trim().length < 3 || comment.trim().length > 1000) return bad(res, 400, "Comment must be 3-1000 characters");
        const order = await ReviewModel.findOrder(orderId);
        if (!order) return bad(res, 404, "Order not found");
        if (String(order.buyerId) !== req.dbUserId) return bad(res, 403, "Forbidden: only the buyer can review this order");
        if (order.status !== "delivered" || order.paymentStatus !== "paid") return bad(res, 400, "Only delivered paid orders can be reviewed");
        const doc = {
          orderId: String(order._id), reviewerId: req.dbUserId, sellerId: String(order.sellerId),
          listingId: String(order.listingId), rating: r, comment: comment.trim(), createdAt: new Date(),
        };
        try {
          const insertedId = await ReviewModel.create(doc);
          res.status(201).json({ success: true, data: { ...doc, _id: String(insertedId) } });
        } catch (e) {
          if (e?.code === 11000) return bad(res, 409, "You have already reviewed this order");
          throw e;
        }
      } catch (e) { console.error(e); bad(res, 500, "Failed to submit review"); }
    },
    async listMine(req, res) {
      res.json({ success: true, data: await ReviewModel.findMine(req.dbUserId) });
    },
    async listBySeller(req, res) {
      const { data, summary } = await ReviewModel.findBySeller(req.params.sellerId);
      res.json({ success: true, data, summary });
    },
    async adminList(req, res) {
      res.json({ success: true, data: await ReviewModel.findAll(req.query.search || "") });
    },
    async adminRemove(req, res) {
      const r = await ReviewModel.deleteById(req.params.id);
      if (!r.deletedCount) return bad(res, 404, "Review not found");
      res.json({ success: true, message: "Review removed" });
    },
  };
}
