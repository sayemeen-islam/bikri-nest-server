import { getDb } from "../../config/db.js";
import { findUserById, oid, usersById } from "../../utils/helpers.js";

const col = async () => (await getDb()).collection("sellerApplications");

export const ApplicationModel = {
  async findByUserAndStatus(userId, status) {
    return (await col()).findOne({ userId, status });
  },
  async create(doc) {
    const { insertedId } = await (await col()).insertOne(doc);
    return insertedId;
  },
  async markUserPending(userId, { businessName, businessDescription }) {
    const db = await getDb();
    await db.collection("user").updateOne({ _id: oid(userId) }, { $set: {
      businessName, businessDescription, sellerStatus: "pending", updatedAt: new Date(),
    }});
  },
  async findLatestByUser(userId) {
    const docs = await (await col()).find({ userId }).sort({ createdAt: -1 }).limit(1).toArray();
    return docs[0] || null;
  },
  async findById(id) {
    return (await col()).findOne({ _id: oid(id) || id });
  },
  async markReviewed(id, status, reviewerId) {
    const now = new Date();
    await (await col()).updateOne({ _id: id }, { $set: { status, reviewedBy: reviewerId, reviewedAt: now, updatedAt: now } });
    return now;
  },
  async findUser(id) {
    return findUserById(await getDb(), id);
  },
  async updateUserFields(userId, set) {
    const db = await getDb();
    await db.collection("user").updateOne({ _id: userId }, { $set: set });
  },
  async listForAdmin(status, search) {
    const db = await getDb();
    const q = {};
    if (status) q.status = status;
    const apps = await db.collection("sellerApplications").find(q).sort({ createdAt: -1 }).limit(200).toArray();
    const [users, reviewers] = await Promise.all([
      usersById(db, apps.map((a) => a.userId)),
      usersById(db, apps.map((a) => a.reviewedBy).filter(Boolean)),
    ]);
    let data = apps.map((a) => ({
      ...a, _id: String(a._id),
      applicant: users.get(String(a.userId)) || null,
      reviewer: a.reviewedBy ? reviewers.get(String(a.reviewedBy)) || null : null,
    }));
    if (search) {
      const s = search.toLowerCase();
      data = data.filter((a) => (a.applicant?.name || "").toLowerCase().includes(s) || (a.applicant?.email || "").toLowerCase().includes(s) || a.businessName.toLowerCase().includes(s));
    }
    return data;
  },
};
