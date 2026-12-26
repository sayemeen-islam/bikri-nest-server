import { getDb } from "../../config/db.js";
import { oid } from "../../utils/helpers.js";

const col = async () => (await getDb()).collection("categories");

export const CategoryModel = {
  async findActive() {
    return (await col()).find({ isActive: { $ne: false } }).sort({ name: 1 }).toArray();
  },
  async findById(id) {
    return (await col()).findOne({ _id: oid(id) || id });
  },
  async findByName(name) {
    const db = await getDb();
    return db.collection("categories").findOne({ name: { $regex: `^${name}$`, $options: "i" } });
  },
  async findAllWithCounts() {
    const db = await getDb();
    const [cats, counts] = await Promise.all([
      db.collection("categories").find({}).sort({ name: 1 }).toArray(),
      db.collection("listings").aggregate([{ $group: { _id: "$categoryId", n: { $sum: 1 } } }]).toArray(),
    ]);
    const cm = new Map(counts.map((c) => [String(c._id), c.n]));
    return cats.map((c) => ({ ...c, _id: String(c._id), listingCount: cm.get(String(c._id)) || 0 }));
  },
  async create(doc) {
    const { insertedId } = await (await col()).insertOne(doc);
    return { ...doc, _id: String(insertedId) };
  },
  async update(id, set) {
    await (await col()).updateOne({ _id: id }, { $set: set });
  },
  async deleteById(id) {
    await (await col()).deleteOne({ _id: id });
  },
  async countListings(categoryId) {
    const db = await getDb();
    return db.collection("listings").countDocuments({ categoryId: String(categoryId) });
  },
};
