import { getDb } from "../db.js";
import { bad, normalizeUser, findUserById, oid } from "../helpers.js";

export function registerUsers(app, { verifyToken }) {
// ---------- Users ----------
app.get("/api/users/me", verifyToken, (req, res) => res.json({ success: true, data: req.user }));
app.patch("/api/users/me", verifyToken, async (req, res) => {
  const allowed = {};
  if (typeof req.body.name === "string" && req.body.name.trim()) allowed.name = req.body.name.trim();
  if (typeof req.body.image === "string") allowed.image = req.body.image;
  if (typeof req.body.phone === "string") allowed.phone = req.body.phone.trim();
  if (typeof req.body.address === "string") allowed.address = req.body.address.trim();
  // Business fields only for sellers / seller applicants; never role/sellerStatus/isBanned.
  if ((req.user.role === "seller" || req.user.sellerStatus === "pending") && typeof req.body.businessName === "string") allowed.businessName = req.body.businessName.trim();
  if ((req.user.role === "seller" || req.user.sellerStatus === "pending") && typeof req.body.businessDescription === "string") allowed.businessDescription = req.body.businessDescription.trim();
  if (!Object.keys(allowed).length) return bad(res, 400, "Nothing to update");
  const db = await getDb();
  await db.collection("user").updateOne({ _id: oid(req.dbUserId) }, { $set: { ...allowed, updatedAt: new Date() } });
  res.json({ success: true, data: normalizeUser(await findUserById(db, req.dbUserId)) });
});
}
