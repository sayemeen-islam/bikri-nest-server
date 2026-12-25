import { getDb } from "../db.js";
import { bad, oid } from "../helpers.js";

export function registerCategories(app, { verifyToken, verifyAdmin }) {
// ---------- Categories ----------
app.get("/api/categories", async (req, res) => {
  try {
    const db = await getDb();
    const cats = await db.collection("categories").find({ isActive: { $ne: false } }).sort({ name: 1 }).toArray();
    res.json({ success: true, data: cats.map((c) => ({ ...c, _id: String(c._id) })) });
  } catch (e) { console.error(e); bad(res, 500, "Failed to load categories"); }
});
app.get("/api/categories/:id", async (req, res) => {
  const db = await getDb();
  const cat = await db.collection("categories").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!cat) return bad(res, 404, "Category not found");
  res.json({ success: true, data: { ...cat, _id: String(cat._id) } });
});
app.get("/api/admin/categories", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const cats = await db.collection("categories").find({}).sort({ name: 1 }).toArray();
  const counts = await db.collection("listings").aggregate([{ $group: { _id: "$categoryId", n: { $sum: 1 } } }]).toArray();
  const cm = new Map(counts.map((c) => [String(c._id), c.n]));
  res.json({ success: true, data: cats.map((c) => ({ ...c, _id: String(c._id), listingCount: cm.get(String(c._id)) || 0 })) });
});
function validateCategory(b) {
  if (!b.name?.trim()) return "Category name is required";
  return null;
}
app.post("/api/admin/categories", verifyToken, verifyAdmin, async (req, res) => {
  const err = validateCategory(req.body); if (err) return bad(res, 400, err);
  const db = await getDb();
  const doc = { name: req.body.name.trim(), description: req.body.description?.trim() || "", image: req.body.image || "", isActive: req.body.isActive !== false, createdAt: new Date(), updatedAt: new Date() };
  try {
    const { insertedId } = await db.collection("categories").insertOne(doc);
    res.status(201).json({ success: true, data: { ...doc, _id: String(insertedId) } });
  } catch { bad(res, 409, "A category with this name already exists"); }
});
app.patch("/api/admin/categories/:id", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const cat = await db.collection("categories").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!cat) return bad(res, 404, "Category not found");
  const set = { updatedAt: new Date() };
  if (req.body.name !== undefined) set.name = String(req.body.name).trim();
  if (req.body.description !== undefined) set.description = String(req.body.description);
  if (req.body.image !== undefined) set.image = String(req.body.image);
  if (typeof req.body.isActive === "boolean") set.isActive = req.body.isActive;
  try {
    await db.collection("categories").updateOne({ _id: cat._id }, { $set: set });
  } catch { return bad(res, 409, "A category with this name already exists"); }
  res.json({ success: true, data: { ...set, _id: String(cat._id) } });
});
app.delete("/api/admin/categories/:id", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const cat = await db.collection("categories").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!cat) return bad(res, 404, "Category not found");
  const n = await db.collection("listings").countDocuments({ categoryId: String(cat._id) });
  if (n > 0) return bad(res, 409, `Category has ${n} listing(s); reassign or remove them first`);
  await db.collection("categories").deleteOne({ _id: cat._id });
  res.json({ success: true, message: "Category deleted" });
});
}
