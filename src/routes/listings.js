import { jwtVerify } from "jose";
import { getDb } from "../db.js";
import {
  CONDITIONS, LISTING_STATUSES, oid, bad, escRe, isPublicListing,
  normalizeRole, findUserById, enrichListings, pageMeta,
} from "../helpers.js";

export function registerListings(app, { verifyToken, verifySeller, verifyApprovedSeller, verifyAdmin, JWKS, CLIENT_URL }) {
// ---------- Listings: public search ----------
app.get("/api/listings", async (req, res) => {
  try {
    const db = await getDb();
    const { search = "", category = "", condition = "", location = "", sortBy = "newest", order = "desc", featured = "" } = req.query;
    const q = { status: { $in: ["approved", "active"] }, isActive: { $ne: false } };
    if (search) q.$or = [{ title: { $regex: escRe(search), $options: "i" } }, { description: { $regex: escRe(search), $options: "i" } }];
    if (category) {
      if (oid(category)) q.categoryId = String(category);
      else {
        const cat = await db.collection("categories").findOne({ name: { $regex: `^${escRe(category)}$`, $options: "i" } });
        q.categoryId = cat ? String(cat._id) : "__none__";
      }
    }
    if (condition && CONDITIONS.includes(condition)) q.condition = condition;
    if (location) q.location = { $regex: escRe(location), $options: "i" };
    if (req.query.minPrice !== undefined || req.query.maxPrice !== undefined) {
      q.price = {};
      const mn = Number(req.query.minPrice), mx = Number(req.query.maxPrice);
      if (Number.isFinite(mn) && req.query.minPrice !== "") q.price.$gte = mn;
      if (Number.isFinite(mx) && req.query.maxPrice !== "") q.price.$lte = mx;
      if (!Object.keys(q.price).length) delete q.price;
    }
    let sort = { createdAt: -1 };
    if (sortBy === "price") sort = { price: order === "asc" ? 1 : -1 };
    else if (sortBy === "popular") sort = { views: -1, createdAt: -1 };
    else if (sortBy === "newest") sort = { createdAt: -1 };
    if (featured) { q.isFeatured = true; sort = { isFeatured: -1, createdAt: -1 }; }
    const meta = pageMeta(req, 0);
    const total = await db.collection("listings").countDocuments(q);
    meta.total = total; meta.totalPages = Math.max(1, Math.ceil(total / meta.limit));
    const items = await db.collection("listings").find(q).sort(sort).skip((meta.page - 1) * meta.limit).limit(meta.limit).toArray();
    res.json({ success: true, data: await enrichListings(db, items), pagination: meta });
  } catch (e) { console.error(e); bad(res, 500, "Failed to load listings"); }
});

// ---------- Listings: seller ----------
app.get("/api/listings/seller/my", verifyToken, verifySeller, async (req, res) => {
  const db = await getDb();
  const items = await db.collection("listings").find({ sellerId: req.dbUserId }).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, data: await enrichListings(db, items) });
});
function validateListingBody(b, partial = false) {
  if (!partial || b.title !== undefined) if (!b.title?.trim()) return "Title is required";
  if (!partial || b.description !== undefined) if (!b.description?.trim()) return "Description is required";
  if (!partial || b.categoryId !== undefined) if (!b.categoryId) return "Category is required";
  if (!partial || b.condition !== undefined) if (!CONDITIONS.includes(b.condition)) return "Valid condition is required";
  if (!partial || b.price !== undefined) if (!(Number(b.price) > 0)) return "Valid price is required";
  if (!partial || b.location !== undefined) if (!b.location?.trim()) return "Location is required";
  if (!partial || b.images !== undefined) if (!Array.isArray(b.images) || !b.images.length) return "At least one image is required";
  return null;
}
app.post("/api/listings", verifyToken, verifyApprovedSeller, async (req, res) => {
  try {
    const err = validateListingBody(req.body); if (err) return bad(res, 400, err);
    const db = await getDb();
    const cat = await db.collection("categories").findOne({ _id: oid(req.body.categoryId) });
    if (!cat || cat.isActive === false) return bad(res, 400, "Valid active category is required");
    const doc = {
      title: req.body.title.trim(), description: req.body.description.trim(),
      images: req.body.images.filter((x) => typeof x === "string" && x),
      price: Number(req.body.price), categoryId: String(cat._id), categoryName: cat.name,
      condition: req.body.condition, location: req.body.location.trim(),
      sellerId: req.dbUserId, status: "pending", isFeatured: false, isActive: true, views: 0,
      createdAt: new Date(), updatedAt: new Date(),
    };
    if (!doc.images.length) return bad(res, 400, "At least one image is required");
    const { insertedId } = await db.collection("listings").insertOne(doc);
    const [one] = await enrichListings(db, [{ ...doc, _id: insertedId }]);
    res.status(201).json({ success: true, data: one });
  } catch (e) { console.error(e); bad(res, 500, "Failed to create listing"); }
});
async function ownListing(req, res) {
  const db = await getDb();
  const item = await db.collection("listings").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!item) { bad(res, 404, "Listing not found"); return null; }
  if (String(item.sellerId) !== req.dbUserId && req.user.role !== "admin") { bad(res, 403, "Forbidden: not your listing"); return null; }
  return { db, item };
}
app.patch("/api/listings/:id", verifyToken, verifyApprovedSeller, async (req, res) => {
  const ctx = await ownListing(req, res); if (!ctx) return;
  const { db, item } = ctx;
  if (item.status === "sold") return bad(res, 400, "Sold listings cannot be edited");
  const err = validateListingBody(req.body, true); if (err) return bad(res, 400, err);
  const set = { updatedAt: new Date() };
  for (const k of ["title", "description", "location"]) if (req.body[k] !== undefined) set[k] = String(req.body[k]).trim();
  if (req.body.price !== undefined) set.price = Number(req.body.price);
  if (req.body.condition !== undefined) set.condition = req.body.condition;
  if (req.body.images !== undefined) set.images = req.body.images.filter((x) => typeof x === "string" && x);
  if (typeof req.body.isActive === "boolean") set.isActive = req.body.isActive;
  if (req.body.categoryId !== undefined) {
    const cat = await db.collection("categories").findOne({ _id: oid(req.body.categoryId) });
    if (!cat) return bad(res, 400, "Valid category is required");
    set.categoryId = String(cat._id); set.categoryName = cat.name;
  }
  const substantive = ["title", "description", "price", "location", "images", "categoryId", "condition"].some((k) => req.body[k] !== undefined);
  if (substantive && item.status === "approved") set.status = "pending"; // reapproval on material edits
  await db.collection("listings").updateOne({ _id: item._id }, { $set: set });
  const [one] = await enrichListings(db, [await db.collection("listings").findOne({ _id: item._id })]);
  res.json({ success: true, data: one });
});
app.delete("/api/listings/:id", verifyToken, verifySeller, async (req, res) => {
  const ctx = await ownListing(req, res); if (!ctx) return;
  // Orders keep title/image/amount snapshots, so history survives deletion.
  await ctx.db.collection("listings").deleteOne({ _id: ctx.item._id });
  res.json({ success: true, message: "Listing deleted" });
});

// ---------- Listings: detail (after seller/my route) ----------
app.get("/api/listings/:id", async (req, res) => {
  try {
    const db = await getDb();
    if (!oid(req.params.id)) return bad(res, 404, "Listing not found");
    let item = await db.collection("listings").findOne({ _id: oid(req.params.id) });
    if (!item) return bad(res, 404, "Listing not found");
    let requesterId = null, requesterRole = null;
    const token = (req.headers.authorization || "").replace("Bearer ", "");
    if (token) {
      try {
        const { payload } = await jwtVerify(token, JWKS, { issuer: CLIENT_URL, audience: CLIENT_URL });
        requesterId = String(payload.sub);
        const u = await findUserById(db, payload.sub);
        requesterRole = u ? normalizeRole(u.role) : null;
      } catch { /* anonymous view */ }
    }
    const privileged = requesterId && (requesterId === String(item.sellerId) || requesterRole === "admin");
    if (!isPublicListing(item) && !privileged) return bad(res, 404, "Listing not found");
    if (isPublicListing(item) && !privileged) {
      await db.collection("listings").updateOne({ _id: item._id }, { $inc: { views: 1 } });
      item = await db.collection("listings").findOne({ _id: item._id });
    }
    const [one] = await enrichListings(db, [item]);
    res.json({ success: true, data: one });
  } catch (e) { console.error(e); bad(res, 500, "Failed to load listing"); }
});

// ---------- Listings: admin ----------
app.get("/api/admin/listings", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const { search = "", category = "", status = "" } = req.query;
  const q = {};
  if (search) q.title = { $regex: escRe(search), $options: "i" };
  if (category) q.categoryId = oid(category) ? String(category) : category;
  if (status) q.status = status;
  const items = await db.collection("listings").find(q).sort({ createdAt: -1 }).limit(200).toArray();
  res.json({ success: true, data: await enrichListings(db, items) });
});
app.patch("/api/admin/listings/:id", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const item = await db.collection("listings").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!item) return bad(res, 404, "Listing not found");
  const set = { updatedAt: new Date() };
  if (req.body.status !== undefined) {
    if (!LISTING_STATUSES.includes(req.body.status)) return bad(res, 400, "Invalid status");
    set.status = req.body.status;
  }
  if (typeof req.body.isFeatured === "boolean") set.isFeatured = req.body.isFeatured;
  if (typeof req.body.isActive === "boolean") set.isActive = req.body.isActive;
  await db.collection("listings").updateOne({ _id: item._id }, { $set: set });
  const [one] = await enrichListings(db, [await db.collection("listings").findOne({ _id: item._id })]);
  res.json({ success: true, data: one });
});
app.delete("/api/admin/listings/:id", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const r = await db.collection("listings").deleteOne({ _id: oid(req.params.id) || req.params.id });
  if (!r.deletedCount) return bad(res, 404, "Listing not found");
  res.json({ success: true, message: "Listing deleted" });
});
}
