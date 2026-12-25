import { getDb } from "../db.js";
import { bad, oid, isPublicListing, findUserById, enrichListings } from "../helpers.js";

export function registerWishlist(app, { verifyToken, verifyUser }) {
// ---------- Wishlist ----------
app.get("/api/wishlist", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  const me = await findUserById(db, req.dbUserId);
  const ids = (me?.wishlist || []).map(String);
  const items = await db.collection("listings").find({ _id: { $in: ids.map(oid).filter(Boolean) } }).toArray();
  const byId = new Map(items.map((i) => [String(i._id), i]));
  const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
  res.json({ success: true, data: await enrichListings(db, ordered) });
});
app.post("/api/wishlist", verifyToken, verifyUser, async (req, res) => {
  const { listingId } = req.body;
  if (!listingId || !oid(listingId)) return bad(res, 400, "Valid listingId is required");
  const db = await getDb();
  const item = await db.collection("listings").findOne({ _id: oid(listingId) });
  if (!item || !isPublicListing(item)) return bad(res, 404, "Listing not found or unavailable");
  await db.collection("user").updateOne({ _id: oid(req.dbUserId) }, { $addToSet: { wishlist: String(item._id) } });
  const me = await findUserById(db, req.dbUserId);
  res.json({ success: true, data: (me?.wishlist || []).map(String), message: "Added to wishlist" });
});
app.delete("/api/wishlist/:listingId", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  await db.collection("user").updateOne({ _id: oid(req.dbUserId) }, { $pull: { wishlist: String(req.params.listingId) } });
  const me = await findUserById(db, req.dbUserId);
  res.json({ success: true, data: (me?.wishlist || []).map(String), message: "Removed from wishlist" });
});
}
