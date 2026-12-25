import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";
import Stripe from "stripe";

const app = express();
const port = process.env.PORT || 8000;
const CLIENT_URL = ((process.env.CLIENT_URL || "http://localhost:3000").startsWith("http")
  ? process.env.CLIENT_URL
  : `http://${process.env.CLIENT_URL}`
).replace(/\/$/, "");
const DB_NAME = process.env.MONGODB_DB_NAME || "BikriNest";
const STRIPE_CURRENCY = (process.env.STRIPE_CURRENCY || "usd").toLowerCase();
const RESERVATION_MS = 30 * 60 * 1000;
const CONDITIONS = ["new", "like-new", "used", "refurbished"];
const LISTING_STATUSES = ["pending", "approved", "rejected", "sold", "active"];

app.use(cors({ origin: CLIENT_URL, credentials: true }));
app.use(express.json());

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

// ---------- MongoDB: cached singleton client (preserved from PizzaHub) ----------
if (!process.env.MONGODB_URI) {
  throw new Error("MONGODB_URI environment variable is not set");
}
let client = new MongoClient(process.env.MONGODB_URI);
let dbPromise = null;
async function getDb() {
  if (client.s?.hasBeenClosed) {
    client = new MongoClient(process.env.MONGODB_URI);
    dbPromise = null;
  }
  if (!dbPromise) {
    dbPromise = client.connect().then(async (c) => {
      const db = c.db(DB_NAME);
      await Promise.all([
        db.collection("categories").createIndex({ name: 1 }, { unique: true }).catch(() => {}),
        db.collection("listings").createIndex({ sellerId: 1, createdAt: -1 }),
        db.collection("listings").createIndex({ categoryId: 1, status: 1 }),
        db.collection("listings").createIndex({ status: 1, isFeatured: -1, createdAt: -1 }),
        db.collection("listings").createIndex({ status: 1, price: 1 }),
        db.collection("listings").createIndex({ status: 1, views: -1 }),
        db.collection("listings").createIndex({ title: "text", description: "text", location: 1 }),
        db.collection("orders").createIndex({ buyerId: 1, createdAt: -1 }),
        db.collection("orders").createIndex({ sellerId: 1, status: 1, createdAt: -1 }),
        db.collection("orders").createIndex({ listingId: 1, status: 1 }),
        db.collection("payments").createIndex({ orderId: 1 }),
        db.collection("payments").createIndex({ transactionId: 1 }, { unique: true }),
        db.collection("reviews").createIndex({ orderId: 1 }, { unique: true }),
        db.collection("reviews").createIndex({ sellerId: 1, createdAt: -1 }),
        db.collection("reviews").createIndex({ reviewerId: 1 }),
        db.collection("sellerApplications").createIndex({ userId: 1, status: 1 }),
        db.collection("sellerApplications").createIndex({ status: 1, createdAt: -1 }),
      ]).catch((e) => console.error("index creation:", e.message));
      return db;
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}
export async function connectToMongoDB() {
  await getDb();
  console.log(`Connected to MongoDB (${DB_NAME})`);
  return client;
}

// ---------- Helpers ----------
const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);
const uidStr = (u) => String(u?._id ?? u?.id ?? "");
const bad = (res, code, msg) => res.status(code).json({ success: false, message: msg });
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isPublicListing = (i) => (i.status === "approved" || i.status === "active") && i.isActive !== false;

function normalizeRole(r) {
  if (r === "admin") return "admin";
  if (r === "seller" || r === "vendor") return "seller";
  return "user"; // customer / unknown -> user
}
function normalizeUser(u) {
  if (!u) return null;
  return {
    id: uidStr(u),
    _id: uidStr(u),
    name: u.name || "",
    email: u.email || "",
    image: u.image || "",
    phone: u.phone || "",
    address: u.address || "",
    role: normalizeRole(u.role),
    sellerStatus: u.sellerStatus || null,
    businessName: u.businessName || "",
    businessDescription: u.businessDescription || "",
    isBanned: Boolean(u.isBanned ?? u.isBlocked),
    wishlist: Array.isArray(u.wishlist) ? u.wishlist.map(String) : [],
    createdAt: u.createdAt || null,
    updatedAt: u.updatedAt || null,
  };
}
async function findUserById(db, id) {
  const o = oid(id);
  if (o) { const u = await db.collection("user").findOne({ _id: o }); if (u) return u; }
  return db.collection("user").findOne({ _id: id });
}
async function usersById(db, ids) {
  const uniq = [...new Set(ids.map(String).filter(Boolean))];
  const docs = await db.collection("user").find({ _id: { $in: uniq.flatMap((v) => [oid(v), v].filter(Boolean)) } }).toArray();
  return new Map(docs.map((d) => [uidStr(d), normalizeUser(d)]));
}
async function sellerRatingMap(db, sellerIds) {
  const ids = [...new Set(sellerIds.map(String))];
  if (!ids.length) return new Map();
  const rows = await db.collection("reviews").aggregate([
    { $match: { sellerId: { $in: ids } } },
    { $group: { _id: "$sellerId", avg: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]).toArray();
  return new Map(rows.map((r) => [String(r._id), { rating: Math.round(r.avg * 10) / 10, reviewCount: r.count }]));
}
async function enrichListings(db, items) {
  if (!items.length) return items;
  const [sellers, cats, ratings] = await Promise.all([
    usersById(db, items.map((i) => i.sellerId)),
    db.collection("categories").find({}).toArray(),
    sellerRatingMap(db, items.map((i) => i.sellerId)),
  ]);
  const catMap = new Map(cats.map((c) => [String(c._id), c]));
  return items.map((i) => {
    const s = sellers.get(String(i.sellerId));
    const cat = catMap.get(String(i.categoryId));
    return {
      ...i, _id: String(i._id), sellerId: String(i.sellerId), categoryId: String(i.categoryId || ""),
      category: cat ? { _id: String(cat._id), name: cat.name, image: cat.image || "" } : null,
      categoryName: cat?.name || i.categoryName || "",
      seller: s ? { id: s.id, name: s.name, image: s.image, businessName: s.businessName, location: s.address || "" } : null,
      sellerName: s?.name || "", businessName: s?.businessName || s?.name || "",
      sellerRating: ratings.get(String(i.sellerId)) || { rating: 0, reviewCount: 0 },
    };
  });
}
async function enrichOrders(db, orders) {
  if (!orders.length) return orders;
  const [people, listings] = await Promise.all([
    usersById(db, [...orders.map((o) => o.buyerId), ...orders.map((o) => o.sellerId)]),
    db.collection("listings").find({ _id: { $in: orders.map((o) => oid(o.listingId)).filter(Boolean) } }).toArray(),
  ]);
  const lm = new Map(listings.map((l) => [String(l._id), l]));
  return orders.map((o) => {
    const l = lm.get(String(o.listingId));
    return {
      ...o, _id: String(o._id), buyerId: String(o.buyerId), sellerId: String(o.sellerId), listingId: String(o.listingId),
      buyer: people.get(String(o.buyerId)) || null,
      seller: people.get(String(o.sellerId)) || null,
      listing: l ? { _id: String(l._id), title: l.title, images: l.images || [], price: l.price, status: l.status } : null,
      listingTitle: o.listingTitle || l?.title || "Listing",
      listingImage: o.listingImage || l?.images?.[0] || "",
    };
  });
}
async function expireReservations(db, listingId) {
  const now = new Date();
  const stale = await db.collection("orders").find({
    listingId: String(listingId), status: "pending", paymentStatus: "unpaid", expiresAt: { $lte: now },
  }).toArray();
  for (const o of stale) {
    await db.collection("orders").updateOne({ _id: o._id, status: "pending" }, { $set: { status: "cancelled", updatedAt: now } });
    await db.collection("payments").updateOne({ orderId: String(o._id), status: "pending" }, { $set: { status: "failed", gatewayResponse: { reason: "reservation_expired" }, updatedAt: now } });
  }
  return stale.length;
}
const pageMeta = (req, total) => {
  const p = Math.max(1, Number(req.query.page) || 1);
  const l = Math.min(48, Math.max(1, Number(req.query.limit) || 12));
  return { page: p, limit: l, total, totalPages: Math.max(1, Math.ceil(total / l)) };
};
function monthlyTrend(col, match) {
  return col.aggregate([
    { $match: match },
    { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, count: { $sum: 1 }, amount: { $sum: { $ifNull: ["$amount", 0] } } } },
    { $sort: { _id: 1 } },
    { $limit: 12 },
  ]).toArray();
}

// ---------- Auth middleware (Better Auth JWT + Jose, preserved pattern) ----------
const JWKS = createRemoteJWKSet(new URL(`${CLIENT_URL}/api/auth/jwks`));
async function verifyToken(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return bad(res, 401, "Unauthorized: token missing");
  let payload;
  try {
    ({ payload } = await jwtVerify(token, JWKS, { issuer: CLIENT_URL, audience: CLIENT_URL }));
  } catch {
    return bad(res, 401, "Unauthorized: invalid or expired token");
  }
  try {
    const db = await getDb();
    const user = await findUserById(db, payload.sub);
    if (!user) return bad(res, 401, "Unauthorized: user not found");
    if (user.isBanned || user.isBlocked) return bad(res, 403, "Forbidden: account is banned");
    req.user = normalizeUser(user);
    req.dbUserId = uidStr(user);
    next();
  } catch (e) {
    console.error(e);
    bad(res, 500, "Server error during authentication");
  }
}
const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : bad(res, 403, "Forbidden: insufficient role");
const verifyAdmin = requireRole("admin");
const verifyUser = requireRole("user", "seller"); // buyer-capable (sellers can buy)
const verifySeller = requireRole("seller");
const verifyApprovedSeller = (req, res, next) => {
  if (req.user?.role !== "seller") return bad(res, 403, "Forbidden: sellers only");
  if (req.user?.sellerStatus !== "approved") return bad(res, 403, "Forbidden: seller application not approved yet");
  next();
};

// ---------- Health ----------
app.get("/", (req, res) => res.json({ success: true, message: "BikriNest API running" }));
app.get("/api/health", (req, res) => res.json({ success: true, message: "BikriNest API running" }));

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

// ---------- Orders ----------
app.get("/api/orders/my", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  const orders = await db.collection("orders").find({ buyerId: req.dbUserId }).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, data: await enrichOrders(db, orders) });
});
app.get("/api/orders/seller/my", verifyToken, verifySeller, async (req, res) => {
  const db = await getDb();
  const orders = await db.collection("orders").find({ sellerId: req.dbUserId }).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, data: await enrichOrders(db, orders) });
});
app.get("/api/orders/:id", verifyToken, async (req, res) => {
  const db = await getDb();
  const order = await db.collection("orders").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!order) return bad(res, 404, "Order not found");
  const involved = [String(order.buyerId), String(order.sellerId)].includes(req.dbUserId) || req.user.role === "admin";
  if (!involved) return bad(res, 403, "Forbidden");
  const [one] = await enrichOrders(db, [order]);
  res.json({ success: true, data: one });
});
app.patch("/api/orders/my/:id/cancel", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  const order = await db.collection("orders").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!order) return bad(res, 404, "Order not found");
  if (String(order.buyerId) !== req.dbUserId) return bad(res, 403, "Forbidden");
  if (!(order.status === "pending" && order.paymentStatus === "unpaid")) return bad(res, 400, "Only unpaid pending orders can be cancelled");
  const now = new Date();
  await db.collection("orders").updateOne({ _id: order._id }, { $set: { status: "cancelled", updatedAt: now } });
  await db.collection("payments").updateOne({ orderId: String(order._id), status: "pending" }, { $set: { status: "failed", updatedAt: now } });
  const [one] = await enrichOrders(db, [await db.collection("orders").findOne({ _id: order._id })]);
  res.json({ success: true, data: one });
});
app.patch("/api/orders/my/:id/deliver", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  const order = await db.collection("orders").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!order) return bad(res, 404, "Order not found");
  if (String(order.buyerId) !== req.dbUserId) return bad(res, 403, "Forbidden");
  if (order.status !== "shipped" || order.paymentStatus !== "paid") return bad(res, 400, "Only shipped paid orders can be marked delivered");
  await db.collection("orders").updateOne({ _id: order._id }, { $set: { status: "delivered", updatedAt: new Date() } });
  const [one] = await enrichOrders(db, [await db.collection("orders").findOne({ _id: order._id })]);
  res.json({ success: true, data: one });
});
app.patch("/api/orders/seller/:id", verifyToken, verifySeller, async (req, res) => {
  const { status } = req.body;
  if (status !== "shipped") return bad(res, 400, "Sellers can only mark orders as shipped");
  const db = await getDb();
  const order = await db.collection("orders").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!order) return bad(res, 404, "Order not found");
  if (String(order.sellerId) !== req.dbUserId) return bad(res, 403, "Forbidden");
  if (order.status !== "confirmed" || order.paymentStatus !== "paid") return bad(res, 400, "Only confirmed paid orders can be shipped");
  await db.collection("orders").updateOne({ _id: order._id }, { $set: { status: "shipped", updatedAt: new Date() } });
  const [one] = await enrichOrders(db, [await db.collection("orders").findOne({ _id: order._id })]);
  res.json({ success: true, data: one });
});
app.get("/api/admin/orders", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const { status = "", paymentStatus = "", search = "" } = req.query;
  const q = {};
  if (status) q.status = status;
  if (paymentStatus) q.paymentStatus = paymentStatus;
  if (search) q._id = oid(search) || search;
  let orders = await db.collection("orders").find(q).sort({ createdAt: -1 }).limit(200).toArray();
  orders = await enrichOrders(db, orders);
  if (search && !oid(search)) {
    const s = search.toLowerCase();
    orders = orders.filter((o) => o._id.includes(search) || (o.buyer?.name || "").toLowerCase().includes(s) || (o.buyer?.email || "").toLowerCase().includes(s));
  }
  res.json({ success: true, data: orders });
});
app.patch("/api/admin/orders/:id/refund", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const order = await db.collection("orders").findOne({ _id: oid(req.params.id) || req.params.id });
  if (!order) return bad(res, 404, "Order not found");
  if (order.paymentStatus !== "paid") return bad(res, 400, "Only paid orders can be refunded");
  const now = new Date();
  await db.collection("orders").updateOne({ _id: order._id }, { $set: { status: "refunded", paymentStatus: "refunded", updatedAt: now } });
  await db.collection("payments").updateOne({ orderId: String(order._id) }, { $set: { status: "refunded", updatedAt: now } });
  await db.collection("listings").updateOne({ _id: oid(order.listingId), status: "sold" }, { $set: { status: "approved", updatedAt: now } });
  const [one] = await enrichOrders(db, [await db.collection("orders").findOne({ _id: order._id })]);
  res.json({ success: true, data: one, message: "Order marked refunded in the marketplace records (process the Stripe refund in Dashboard if required)" });
});

// ---------- Payments: one-time dynamic Stripe checkout + verification (no webhooks) ----------
app.post("/api/payments/create-checkout-session", verifyToken, verifyUser, async (req, res) => {
  try {
    if (!stripe) return bad(res, 500, "Stripe is not configured");
    const { listingId, shippingAddress } = req.body;
    if (!listingId || !oid(listingId)) return bad(res, 400, "Valid listingId is required");
    const addr = typeof shippingAddress === "string" ? shippingAddress.trim() : shippingAddress;
    const addrOk = typeof addr === "string" ? addr.length >= 8 : addr && addr.address?.trim() && addr.name?.trim() && addr.phone?.trim();
    if (!addrOk) return bad(res, 400, "Shipping name, phone and address are required");
    const db = await getDb();
    const listing = await db.collection("listings").findOne({ _id: oid(listingId) });
    if (!listing || !isPublicListing(listing)) return bad(res, 404, "Listing not found or unavailable");
    if (String(listing.sellerId) === req.dbUserId) return bad(res, 403, "You cannot buy your own listing");
    const seller = await findUserById(db, listing.sellerId);
    if (!seller || normalizeRole(seller.role) !== "seller" || seller.sellerStatus !== "approved") return bad(res, 403, "Seller is not an approved seller");
    await expireReservations(db, listing._id);
    const activeReservation = await db.collection("orders").findOne({
      listingId: String(listing._id), status: "pending", paymentStatus: "unpaid", expiresAt: { $gt: new Date() },
    });
    if (activeReservation) return bad(res, 409, "This listing is currently reserved by another buyer");
    const alreadyPaid = await db.collection("orders").findOne({ listingId: String(listing._id), paymentStatus: "paid" });
    if (alreadyPaid) return bad(res, 409, "This listing has already been sold");
    const dupMine = await db.collection("orders").findOne({ buyerId: req.dbUserId, listingId: String(listing._id), status: "pending", paymentStatus: "unpaid" });
    if (dupMine) return bad(res, 409, "You already have a pending checkout for this listing");
    const amount = Number(listing.price);
    const now = new Date();
    const orderDoc = {
      buyerId: req.dbUserId, sellerId: String(listing.sellerId), listingId: String(listing._id),
      listingTitle: listing.title, listingImage: listing.images?.[0] || "",
      amount, status: "pending", paymentStatus: "unpaid",
      shippingAddress: typeof addr === "string" ? { address: addr } : { name: addr.name.trim(), phone: addr.phone.trim(), address: addr.address.trim(), city: addr.city?.trim() || "", postalCode: addr.postalCode?.trim() || "" },
      expiresAt: new Date(now.getTime() + RESERVATION_MS),
      createdAt: now, updatedAt: now,
    };
    const { insertedId: orderId } = await db.collection("orders").insertOne(orderDoc);
    const paymentDoc = {
      orderId: String(orderId), transactionId: `pending_${orderId.toString()}`,
      amount, method: "stripe", status: "pending", gatewayResponse: null,
      buyerId: req.dbUserId, sellerId: String(listing.sellerId), listingId: String(listing._id), currency: STRIPE_CURRENCY.toUpperCase(),
      createdAt: now, updatedAt: now,
    };
    await db.collection("payments").insertOne(paymentDoc);
    let session;
    try {
      session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: [{
          quantity: 1,
          price_data: {
            currency: STRIPE_CURRENCY,
            unit_amount: Math.round(amount * 100),
            product_data: { name: listing.title, description: String(listing.description || "").slice(0, 500), images: listing.images?.slice(0, 1) || undefined },
          },
        }],
        success_url: `${CLIENT_URL}/payment/verify?session_id={CHECKOUT_SESSION_ID}&orderId=${orderId.toString()}`,
        cancel_url: `${CLIENT_URL}/listings/${listing._id}?payment=cancelled`,
        metadata: { orderId: orderId.toString(), listingId: String(listing._id), buyerId: req.dbUserId, sellerId: String(listing.sellerId) },
        client_reference_id: req.dbUserId,
        payment_intent_data: { metadata: { orderId: orderId.toString(), listingId: String(listing._id) } },
      });
    } catch (e) {
      await db.collection("orders").updateOne({ _id: orderId }, { $set: { status: "cancelled", updatedAt: new Date() } });
      await db.collection("payments").updateOne({ orderId: String(orderId) }, { $set: { status: "failed", updatedAt: new Date() } });
      console.error("stripe session:", e.message);
      return bad(res, 500, "Failed to create checkout session");
    }
    await db.collection("payments").updateOne({ orderId: String(orderId) }, { $set: { transactionId: session.id, stripeSessionId: session.id, updatedAt: new Date() } });
    res.json({ success: true, url: session.url, sessionId: session.id, orderId: String(orderId) });
  } catch (e) { console.error(e); bad(res, 500, "Failed to create checkout session"); }
});
app.post("/api/payments/verify", verifyToken, verifyUser, async (req, res) => {
  try {
    if (!stripe) return bad(res, 500, "Stripe is not configured");
    const { sessionId, orderId } = req.body;
    if (!sessionId) return bad(res, 400, "sessionId is required");
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (!session || session.metadata?.buyerId !== req.dbUserId) return bad(res, 403, "Forbidden: session does not belong to you");
    const expectedOrderId = orderId || session.metadata?.orderId;
    if (expectedOrderId && session.metadata?.orderId !== String(expectedOrderId)) return bad(res, 403, "Forbidden: session order mismatch");
    if (session.payment_status !== "paid") return bad(res, 402, "Payment not completed");
    const db = await getDb();
    const order = await db.collection("orders").findOne({ _id: oid(session.metadata.orderId) });
    if (!order) return bad(res, 404, "Order not found");
    if (String(order.buyerId) !== req.dbUserId) return bad(res, 403, "Forbidden");
    const expectedCents = Math.round(Number(order.amount) * 100);
    if (session.amount_total !== expectedCents) return bad(res, 400, "Paid amount does not match the order amount");
    if ((session.currency || "").toLowerCase() !== STRIPE_CURRENCY) return bad(res, 400, "Currency does not match the order");
    if (order.paymentStatus === "paid" && order.status !== "pending") {
      const [one] = await enrichOrders(db, [order]);
      return res.json({ success: true, data: one, alreadyVerified: true });
    }
    const txnId = session.payment_intent ? String(session.payment_intent) : session.id;
    const now = new Date();
    // Atomic claim: only one verification can flip pending->paid.
    const claim = await db.collection("payments").findOneAndUpdate(
      { orderId: String(order._id), status: "pending" },
      { $set: { status: "paid", transactionId: txnId, gatewayResponse: { sessionId: session.id, paymentIntent: session.payment_intent || null, paymentStatus: session.payment_status }, updatedAt: now } },
      { returnDocument: "after" }
    );
    if (!claim) {
      const existing = await db.collection("payments").findOne({ orderId: String(order._id) });
      if (existing?.status === "paid") {
        const [one] = await enrichOrders(db, [await db.collection("orders").findOne({ _id: order._id })]);
        return res.json({ success: true, data: one, alreadyVerified: true });
      }
      return bad(res, 409, "Payment record is not pending");
    }
    await db.collection("orders").updateOne({ _id: order._id }, { $set: { status: "confirmed", paymentStatus: "paid", updatedAt: now } });
    await db.collection("listings").updateOne({ _id: oid(order.listingId), status: { $in: ["approved", "active"] } }, { $set: { status: "sold", updatedAt: now } });
    const [one] = await enrichOrders(db, [await db.collection("orders").findOne({ _id: order._id })]);
    res.json({ success: true, data: one });
  } catch (e) {
    if (e?.code === 11000) return bad(res, 409, "This transaction has already been recorded");
    console.error("stripe verify:", e.message);
    bad(res, 500, "Failed to verify payment");
  }
});
app.get("/api/payments/my", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  const payments = await db.collection("payments").find({ buyerId: req.dbUserId }).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, data: payments.map((p) => ({ ...p, _id: String(p._id) })) });
});
app.get("/api/admin/transactions", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const txs = await db.collection("payments").find({}).sort({ createdAt: -1 }).limit(200).toArray();
  const people = await usersById(db, [...txs.map((t) => t.buyerId), ...txs.map((t) => t.sellerId)]);
  const orderIds = txs.map((t) => oid(t.orderId)).filter(Boolean);
  const orders = await db.collection("orders").find({ _id: { $in: orderIds } }).toArray();
  const om = new Map(orders.map((o) => [String(o._id), o]));
  res.json({ success: true, data: txs.map((t) => ({
    ...t, _id: String(t._id),
    buyer: people.get(String(t.buyerId)) || null, seller: people.get(String(t.sellerId)) || null,
    order: om.get(String(t.orderId)) ? { _id: String(t.orderId), ...om.get(String(t.orderId)), _id: String(t.orderId) } : null,
  })) });
});

// ---------- Reviews ----------
app.post("/api/reviews", verifyToken, verifyUser, async (req, res) => {
  try {
    const { orderId, rating, comment } = req.body;
    if (!orderId || !oid(orderId)) return bad(res, 400, "Valid orderId is required");
    const r = Number(rating);
    if (!Number.isInteger(r) || r < 1 || r > 5) return bad(res, 400, "Rating must be between 1 and 5");
    if (!comment?.trim() || comment.trim().length < 3 || comment.trim().length > 1000) return bad(res, 400, "Comment must be 3-1000 characters");
    const db = await getDb();
    const order = await db.collection("orders").findOne({ _id: oid(orderId) });
    if (!order) return bad(res, 404, "Order not found");
    if (String(order.buyerId) !== req.dbUserId) return bad(res, 403, "Forbidden: only the buyer can review this order");
    if (order.status !== "delivered" || order.paymentStatus !== "paid") return bad(res, 400, "Only delivered paid orders can be reviewed");
    const doc = {
      orderId: String(order._id), reviewerId: req.dbUserId, sellerId: String(order.sellerId),
      listingId: String(order.listingId), rating: r, comment: comment.trim(), createdAt: new Date(),
    };
    try {
      const { insertedId } = await db.collection("reviews").insertOne(doc);
      res.status(201).json({ success: true, data: { ...doc, _id: String(insertedId) } });
    } catch (e) {
      if (e?.code === 11000) return bad(res, 409, "You have already reviewed this order");
      throw e;
    }
  } catch (e) { console.error(e); bad(res, 500, "Failed to submit review"); }
});
app.get("/api/reviews/my", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  const reviews = await db.collection("reviews").find({ reviewerId: req.dbUserId }).sort({ createdAt: -1 }).toArray();
  const sellers = await usersById(db, reviews.map((r) => r.sellerId));
  const listings = await db.collection("listings").find({ _id: { $in: reviews.map((r) => oid(r.listingId)).filter(Boolean) } }).toArray();
  const lm = new Map(listings.map((l) => [String(l._id), l]));
  res.json({ success: true, data: reviews.map((r) => ({
    ...r, _id: String(r._id),
    seller: sellers.get(String(r.sellerId)) || null,
    listing: lm.get(String(r.listingId)) ? { _id: String(r.listingId), title: lm.get(String(r.listingId)).title, images: lm.get(String(r.listingId)).images } : null,
  })) });
});
app.get("/api/reviews/seller/:sellerId", async (req, res) => {
  const db = await getDb();
  const sellerId = String(req.params.sellerId);
  const reviews = await db.collection("reviews").find({ sellerId }).sort({ createdAt: -1 }).limit(50).toArray();
  const reviewers = await usersById(db, reviews.map((r) => r.reviewerId));
  const summary = reviews.length
    ? { rating: Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) * 10) / 10, reviewCount: reviews.length }
    : { rating: 0, reviewCount: 0 };
  res.json({ success: true, data: reviews.map((r) => ({ ...r, _id: String(r._id), reviewer: reviewers.get(String(r.reviewerId)) || null })), summary });
});
app.get("/api/admin/reviews", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const { search = "" } = req.query;
  let reviews = await db.collection("reviews").find({}).sort({ createdAt: -1 }).limit(200).toArray();
  const people = await usersById(db, [...reviews.map((r) => r.reviewerId), ...reviews.map((r) => r.sellerId)]);
  let data = reviews.map((r) => ({
    ...r, _id: String(r._id),
    reviewer: people.get(String(r.reviewerId)) || null, seller: people.get(String(r.sellerId)) || null,
  }));
  if (search) {
    const s = search.toLowerCase();
    data = data.filter((r) => r.comment.toLowerCase().includes(s) || (r.reviewer?.name || "").toLowerCase().includes(s) || (r.reviewer?.email || "").toLowerCase().includes(s));
  }
  res.json({ success: true, data });
});
app.delete("/api/admin/reviews/:id", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const r = await db.collection("reviews").deleteOne({ _id: oid(req.params.id) || req.params.id });
  if (!r.deletedCount) return bad(res, 404, "Review not found");
  res.json({ success: true, message: "Review removed" });
});

// ---------- Stats: MongoDB aggregation ----------
app.get("/api/stats/user", verifyToken, verifyUser, async (req, res) => {
  const db = await getDb();
  const [agg, me, recentOrdersRaw, recentReviews] = await Promise.all([
    db.collection("orders").aggregate([
      { $match: { buyerId: req.dbUserId } },
      { $group: { _id: null, totalOrders: { $sum: 1 }, totalSpent: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } }, delivered: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } } } },
    ]).toArray(),
    findUserById(db, req.dbUserId),
    db.collection("orders").find({ buyerId: req.dbUserId }).sort({ createdAt: -1 }).limit(5).toArray(),
    db.collection("reviews").find({ reviewerId: req.dbUserId }).sort({ createdAt: -1 }).limit(5).toArray(),
  ]);
  res.json({ success: true, data: {
    totalOrders: agg[0]?.totalOrders || 0, totalSpent: agg[0]?.totalSpent || 0, deliveredOrders: agg[0]?.delivered || 0,
    wishlistCount: (me?.wishlist || []).length,
    recentOrders: await enrichOrders(db, recentOrdersRaw),
    recentReviews: recentReviews.map((r) => ({ ...r, _id: String(r._id) })),
  }});
});
app.get("/api/stats/seller", verifyToken, verifyApprovedSeller, async (req, res) => {
  const db = await getDb();
  const [byStatus, salesAgg, trend, topListings] = await Promise.all([
    db.collection("listings").aggregate([
      { $match: { sellerId: req.dbUserId } },
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ]).toArray(),
    db.collection("orders").aggregate([
      { $match: { sellerId: req.dbUserId } },
      { $group: { _id: null, totalOrders: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } }, pendingShipments: { $sum: { $cond: [{ $eq: ["$status", "confirmed"] }, 1, 0] } } } },
    ]).toArray(),
    monthlyTrend(db.collection("orders"), { sellerId: req.dbUserId, paymentStatus: "paid" }),
    db.collection("listings").find({ sellerId: req.dbUserId }).sort({ views: -1 }).limit(5).toArray(),
  ]);
  const counts = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
  const totalListings = byStatus.reduce((s, r) => s + r.n, 0);
  res.json({ success: true, data: {
    totalListings,
    activeListings: (counts.approved || 0) + (counts.active || 0),
    pendingListings: counts.pending || 0,
    soldListings: counts.sold || 0,
    rejectedListings: counts.rejected || 0,
    totalOrders: salesAgg[0]?.totalOrders || 0,
    totalRevenue: salesAgg[0]?.revenue || 0,
    pendingShipments: salesAgg[0]?.pendingShipments || 0,
    monthlySales: trend,
    topListings: await enrichListings(db, topListings),
  }});
});
app.get("/api/stats/admin", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const [usersByRole, listingsByStatus, appsByStatus, orderAgg, revenueTrend, orderTrend, listingTrend, popularCats] = await Promise.all([
    db.collection("user").aggregate([{ $group: { _id: { $ifNull: ["$role", "user"] }, n: { $sum: 1 } } }]).toArray(),
    db.collection("listings").aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]).toArray(),
    db.collection("sellerApplications").aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]).toArray(),
    db.collection("orders").aggregate([
      { $group: { _id: null, totalOrders: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } } } },
    ]).toArray(),
    monthlyTrend(db.collection("payments"), { status: "paid" }),
    monthlyTrend(db.collection("orders"), {}),
    monthlyTrend(db.collection("listings"), {}),
    db.collection("listings").aggregate([
      { $lookup: { from: "categories", localField: "categoryId", foreignField: "_id", as: "cat" } },
      { $group: { _id: "$categoryId", n: { $sum: 1 } } },
      { $sort: { n: -1 } }, { $limit: 6 },
    ]).toArray(),
  ]);
  // categoryId is stored as string while categories._id is ObjectId: resolve names by string map.
  const cats = await db.collection("categories").find({}).toArray();
  const catName = new Map(cats.map((c) => [String(c._id), c.name]));
  const roleCounts = { user: 0, seller: 0, vendor: 0, customer: 0, admin: 0 };
  usersByRole.forEach((r) => { roleCounts[r._id] = r.n; });
  const listingCounts = Object.fromEntries(listingsByStatus.map((r) => [r._id, r.n]));
  const appCounts = Object.fromEntries(appsByStatus.map((r) => [r._id, r.n]));
  res.json({ success: true, data: {
    totalUsers: usersByRole.reduce((s, r) => s + r.n, 0),
    totalSellers: (roleCounts.seller || 0) + (roleCounts.vendor || 0),
    totalBuyers: (roleCounts.user || 0) + (roleCounts.customer || 0),
    totalAdmins: roleCounts.admin || 0,
    pendingSellers: appCounts.pending || 0,
    sellerApplications: appCounts,
    totalListings: listingsByStatus.reduce((s, r) => s + r.n, 0),
    activeListings: (listingCounts.approved || 0) + (listingCounts.active || 0),
    pendingListings: listingCounts.pending || 0,
    soldListings: listingCounts.sold || 0,
    listingsByStatus: listingCounts,
    totalOrders: orderAgg[0]?.totalOrders || 0,
    totalRevenue: orderAgg[0]?.revenue || 0,
    monthlyRevenue: revenueTrend,
    monthlyOrders: orderTrend,
    monthlyListings: listingTrend,
    popularCategories: popularCats.map((c) => ({ categoryId: String(c._id), name: catName.get(String(c._id)) || "Unknown", listings: c.n })),
  }});
});

// ---------- Admin users ----------
app.get("/api/admin/users", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const { search = "", role = "" } = req.query;
  const q = {};
  if (role) q.role = role === "user" ? { $in: ["user", "customer", null] } : role === "seller" ? { $in: ["seller", "vendor"] } : role;
  if (search) q.$or = [{ name: { $regex: escRe(search), $options: "i" } }, { email: { $regex: escRe(search), $options: "i" } }];
  const users = await db.collection("user").find(q).sort({ createdAt: -1 }).limit(200).toArray();
  res.json({ success: true, data: users.map(normalizeUser) });
});
app.patch("/api/admin/users/:id", verifyToken, verifyAdmin, async (req, res) => {
  const db = await getDb();
  const target = await findUserById(db, req.params.id);
  if (!target) return bad(res, 404, "User not found");
  const targetId = uidStr(target);
  if (targetId === req.dbUserId && req.body.isBanned === true) return bad(res, 400, "You cannot ban your own account");
  if (targetId === req.dbUserId && req.body.role && req.body.role !== "admin") return bad(res, 400, "You cannot demote your own admin account");
  const set = { updatedAt: new Date() };
  if (typeof req.body.isBanned === "boolean") { set.isBanned = req.body.isBanned; set.isBlocked = req.body.isBanned; }
  if (req.body.role !== undefined) {
    if (!["admin", "user", "seller"].includes(req.body.role)) return bad(res, 400, "Invalid role");
    set.role = req.body.role;
    if (req.body.role === "seller" && !req.body.sellerStatus) set.sellerStatus = "approved";
    if (req.body.role === "user" && !req.body.sellerStatus) set.sellerStatus = null;
  }
  if (req.body.sellerStatus !== undefined) {
    if (![null, "pending", "approved", "rejected"].includes(req.body.sellerStatus)) return bad(res, 400, "Invalid sellerStatus");
    set.sellerStatus = req.body.sellerStatus;
  }
  await db.collection("user").updateOne({ _id: target._id }, { $set: set });
  res.json({ success: true, data: normalizeUser(await findUserById(db, targetId)) });
});

app.use((req, res) => bad(res, 404, "Route not found"));
app.use((err, req, res, next) => { console.error(err); bad(res, 500, "Server error"); });

connectToMongoDB().catch((e) => console.error("Mongo connect failed:", e.message));
if (process.env.VERCEL !== "1") {
  app.listen(port, () => console.log(`Server is running on port ${port}`));
}
export default app;
