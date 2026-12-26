import { getDb } from "../../config/db.js";
import { findUserById, oid } from "../../utils/helpers.js";

export const UserModel = {
  async findById(id) {
    const db = await getDb();
    return findUserById(db, id);
  },
  async updateProfile(id, allowed) {
    const db = await getDb();
    await db.collection("user").updateOne(
      { _id: oid(id) },
      { $set: { ...allowed, updatedAt: new Date() } }
    );
    return findUserById(db, id);
  },
};
