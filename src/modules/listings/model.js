import { getDb } from "../../config/db.js";
import { enrichListings, oid } from "../../utils/helpers.js";

const col = async () => (await getDb()).collection("listings");

export const ListingModel = {
  async searchPublic(q, sort, page, limit) {
    const db = await getDb();
    const total = await db.collection("listings").countDocuments(q);
    const items = await db.collection("listings").find(q).sort(sort).skip((page - 1) * limit).limit(limit).toArray();
    return { items: await enrichListings(db, items), total };
  },
  async findCategoryIdsMatching(nameRegex) {
    const db = await getDb();
    const docs = await db.collection("categories").find({ name: nameRegex }, { projection: { _id: 1 } }).toArray();
    return docs.map((d) => String(d._id));
  },
  async findCategoryByName(nameRegex) {
    const db = await getDb();
    return db.collection("categories").findOne({ name: nameRegex });
  },
  async findCategoryById(id) {
    const db = await getDb();
    return db.collection("categories").findOne({ _id: oid(id) });
  },
  async findPaidOrderForBuyer(buyerId, listingId) {
    return (await getDb()).collection("orders").findOne({
      buyerId: String(buyerId), listingId: String(listingId),
      paymentStatus: { $in: ["paid", "refunded"] },
    });
  },
  async findBySeller(sellerId) {
    const db = await getDb();
    const items = await db.collection("listings").find({ sellerId }).sort({ createdAt: -1 }).toArray();
    return enrichListings(db, items);
  },
  async findById(id) {
    return (await col()).findOne({ _id: oid(id) || id });
  },
  async findByObjectId(id) {
    return (await col()).findOne({ _id: id });
  },
  async create(doc) {
    const { insertedId } = await (await col()).insertOne(doc);
    const db = await getDb();
    const [one] = await enrichListings(db, [{ ...doc, _id: insertedId }]);
    return one;
  },
  async update(id, set) {
    await (await col()).updateOne({ _id: id }, { $set: set });
    const db = await getDb();
    const [one] = await enrichListings(db, [await db.collection("listings").findOne({ _id: id })]);
    return one;
  },
  async deleteById(id) {
    return (await col()).deleteOne({ _id: id });
  },
  async incrementViews(id) {
    await (await col()).updateOne({ _id: id }, { $inc: { views: 1 } });
  },
  async enrichOne(item) {
    const [one] = await enrichListings(await getDb(), [item]);
    return one;
  },
  async findAdmin(q) {
    const db = await getDb();
    const items = await db.collection("listings").find(q).sort({ createdAt: -1 }).limit(200).toArray();
    return enrichListings(db, items);
  },
};
