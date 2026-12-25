import { getDb } from "../db.js";
import { bad, oid, usersById } from "../helpers.js";

export function registerReviews(app, { verifyToken, verifyUser, verifyAdmin }) {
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
}
