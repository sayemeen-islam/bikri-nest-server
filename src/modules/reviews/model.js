import { getDb } from "../../config/db.js";
import { oid, usersById } from "../../utils/helpers.js";

export const ReviewModel = {
  async findOrder(orderId) {
    return (await getDb()).collection("orders").findOne({ _id: oid(orderId) });
  },
  async create(doc) {
    const { insertedId } = await (await getDb()).collection("reviews").insertOne(doc);
    return insertedId;
  },
  async findMine(reviewerId) {
    const db = await getDb();
    const reviews = await db.collection("reviews").find({ reviewerId }).sort({ createdAt: -1 }).toArray();
    const sellers = await usersById(db, reviews.map((r) => r.sellerId));
    const listings = await db.collection("listings").find({ _id: { $in: reviews.map((r) => oid(r.listingId)).filter(Boolean) } }).toArray();
    const lm = new Map(listings.map((l) => [String(l._id), l]));
    return reviews.map((r) => ({
      ...r, _id: String(r._id),
      seller: sellers.get(String(r.sellerId)) || null,
      listing: lm.get(String(r.listingId)) ? { _id: String(r.listingId), title: lm.get(String(r.listingId)).title, images: lm.get(String(r.listingId)).images } : null,
    }));
  },
  async findBySeller(sellerId) {
    const db = await getDb();
    const reviews = await db.collection("reviews").find({ sellerId: String(sellerId) }).sort({ createdAt: -1 }).limit(50).toArray();
    const reviewers = await usersById(db, reviews.map((r) => r.reviewerId));
    const summary = reviews.length
      ? { rating: Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) * 10) / 10, reviewCount: reviews.length }
      : { rating: 0, reviewCount: 0 };
    return {
      data: reviews.map((r) => ({ ...r, _id: String(r._id), reviewer: reviewers.get(String(r.reviewerId)) || null })),
      summary,
    };
  },
  async findAll(search) {
    const db = await getDb();
    const reviews = await db.collection("reviews").find({}).sort({ createdAt: -1 }).limit(200).toArray();
    const people = await usersById(db, [...reviews.map((r) => r.reviewerId), ...reviews.map((r) => r.sellerId)]);
    let data = reviews.map((r) => ({
      ...r, _id: String(r._id),
      reviewer: people.get(String(r.reviewerId)) || null,
      seller: people.get(String(r.sellerId)) || null,
    }));
    if (search) {
      const s = search.toLowerCase();
      data = data.filter((r) => r.comment.toLowerCase().includes(s) || (r.reviewer?.name || "").toLowerCase().includes(s) || (r.reviewer?.email || "").toLowerCase().includes(s));
    }
    return data;
  },
  async deleteById(id) {
    return (await getDb()).collection("reviews").deleteOne({ _id: oid(id) || id });
  },
};
