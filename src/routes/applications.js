import { getDb } from "../db.js";
import { bad, oid, usersById, findUserById, normalizeRole, uidStr } from "../helpers.js";

export function registerSellerApplications(app, { verifyToken, verifyAdmin }) {
// ---------- Seller applications ----------
app.post("/api/seller-applications", verifyToken, async (req, res) => {
  try {
    const { businessName, businessDescription, nidOrDocument } = req.body;
    if (!businessName?.trim()) return bad(res, 400, "Business name is required");
    if (!businessDescription?.trim()) return bad(res, 400, "Business description is required");
    if (!nidOrDocument?.trim()) return bad(res, 400, "NID or document information is required");
    if (req.user.role === "admin") return bad(res, 403, "Admins cannot apply to be sellers");
    if (req.user.role === "seller" && req.user.sellerStatus === "approved") return bad(res, 409, "You are already an approved seller");
    const db = await getDb();
    const pending = await db.collection("sellerApplications").findOne({ userId: req.dbUserId, status: "pending" });
    if (pending) return bad(res, 409, "You already have a pending seller application");
    const previous = await db.collection("sellerApplications").findOne({ userId: req.dbUserId, status: "approved" });
    if (previous) return bad(res, 409, "You already have an approved seller application");
    const doc = {
      userId: req.dbUserId, businessName: businessName.trim(), businessDescription: businessDescription.trim(),
      nidOrDocument: nidOrDocument.trim(), status: "pending", reviewedBy: null, reviewedAt: null,
      createdAt: new Date(), updatedAt: new Date(),
    };
    const { insertedId } = await db.collection("sellerApplications").insertOne(doc);
    await db.collection("user").updateOne({ _id: oid(req.dbUserId) }, { $set: {
      businessName: doc.businessName, businessDescription: doc.businessDescription,
      sellerStatus: "pending", updatedAt: new Date(),
      ...(req.user.role === "seller" ? {} : {}),
    }});
    res.status(201).json({ success: true, data: { ...doc, _id: String(insertedId) } });
  } catch (e) { console.error(e); bad(res, 500, "Failed to submit seller application"); }
});
app.get("/api/seller-applications/me", verifyToken, async (req, res) => {
  const db = await getDb();
  const appDoc = await db.collection("sellerApplications").find({ userId: req.dbUserId }).sort({ createdAt: -1 }).limit(1).toArray();
  res.json({ success: true, data: appDoc[0] ? { ...appDoc[0], _id: String(appDoc[0]._id) } : null });
});
app.get("/api/admin/seller-applications", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const { status = "", search = "" } = req.query;
  const q = {};
  if (status) q.status = status;
  let apps = await db.collection("sellerApplications").find(q).sort({ createdAt: -1 }).limit(200).toArray();
  const users = await usersById(db, apps.map((a) => a.userId));
  const reviewers = await usersById(db, apps.map((a) => a.reviewedBy).filter(Boolean));
  let data = apps.map((a) => ({
    ...a, _id: String(a._id),
    applicant: users.get(String(a.userId)) || null,
    reviewer: a.reviewedBy ? reviewers.get(String(a.reviewedBy)) || null : null,
  }));
  if (search) {
    const s = search.toLowerCase();
    data = data.filter((a) => (a.applicant?.name || "").toLowerCase().includes(s) || (a.applicant?.email || "").toLowerCase().includes(s) || a.businessName.toLowerCase().includes(s));
  }
  res.json({ success: true, data });
});
app.patch("/api/admin/seller-applications/:id", verifyToken, verifyAdmin, async (req, res) => {
  const { status } = req.body;
  if (!["approved", "rejected"].includes(status)) return bad(res, 400, "Invalid status");
  const db = await getDb();
  const doc = await db.collection("sellerApplications").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!doc) return bad(res, 404, "Application not found");
  if (doc.status !== "pending") return bad(res, 409, "Application already reviewed");
  if (String(doc.userId) === req.dbUserId) return bad(res, 403, "You cannot review your own application");
  const now = new Date();
  await db.collection("sellerApplications").updateOne({ _id: doc._id }, { $set: { status, reviewedBy: req.dbUserId, reviewedAt: now, updatedAt: now } });
  const user = await findUserById(db, doc.userId);
  if (user) {
    const set = { sellerStatus: status, businessName: doc.businessName, businessDescription: doc.businessDescription, updatedAt: now };
    if (status === "approved") set.role = "seller";
    else if (normalizeRole(user.role) === "seller") set.role = "user"; // rejected seller applicant stays a buyer
    await db.collection("user").updateOne({ _id: user._id }, { $set: set });
  }
  res.json({ success: true, message: `Seller application ${status}` });
});
}
