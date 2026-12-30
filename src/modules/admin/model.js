import { getDb } from "../../config/db.js";
import { findUserById, normalizeUser } from "../../utils/helpers.js";

export const AdminUserModel = {
  async findAll(q) {
    const users = await (await getDb()).collection("user").find(q).sort({ createdAt: -1 }).limit(200).toArray();
    return users.map(normalizeUser);
  },
  async findById(id) {
    return findUserById(await getDb(), id);
  },
  async update(id, set) {
    await (await getDb()).collection("user").updateOne({ _id: id }, { $set: set });
  },
  // Keep the seller-application history consistent when approval/rejection
  // happens from Manage Users/Sellers instead of the applications inbox.
  async syncPendingApplication(userId, status, reviewerId) {
    await (await getDb()).collection("sellerApplications").updateOne(
      { userId: String(userId), status: "pending" },
      { $set: { status, reviewedBy: String(reviewerId), reviewedAt: new Date(), updatedAt: new Date() } }
    );
  },
};
