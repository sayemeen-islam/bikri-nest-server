import { getDb } from "../../config/db.js";
import { enrichListings, findUserById, oid } from "../../utils/helpers.js";

export const WishlistModel = {
  async getIds(userId) {
    const me = await findUserById(await getDb(), userId);
    return (me?.wishlist || []).map(String);
  },
  async findEnrichedByIds(ids) {
    const db = await getDb();
    const items = await db.collection("listings").find({ _id: { $in: ids.map(oid).filter(Boolean) } }).toArray();
    const byId = new Map(items.map((i) => [String(i._id), i]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    return enrichListings(db, ordered);
  },
  async findListing(id) {
    return (await getDb()).collection("listings").findOne({ _id: oid(id) });
  },
  async add(userId, listingId) {
    const db = await getDb();
    await db.collection("user").updateOne({ _id: oid(userId) }, { $addToSet: { wishlist: String(listingId) } });
    const me = await findUserById(db, userId);
    return (me?.wishlist || []).map(String);
  },
  async remove(userId, listingId) {
    const db = await getDb();
    await db.collection("user").updateOne({ _id: oid(userId) }, { $pull: { wishlist: String(listingId) } });
    const me = await findUserById(db, userId);
    return (me?.wishlist || []).map(String);
  },
};
