import { ObjectId } from "mongodb";

export const CONDITIONS = ["new", "like-new", "used", "refurbished"];
export const LISTING_STATUSES = ["pending", "approved", "rejected", "sold", "active"];

// ---------- Helpers ----------
export const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);
export const uidStr = (u) => String(u?._id ?? u?.id ?? "");
export const bad = (res, code, msg) => res.status(code).json({ success: false, message: msg });
export const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const isPublicListing = (i) => (i.status === "approved" || i.status === "active") && i.isActive !== false;

export function normalizeRole(r) {
  if (r === "admin") return "admin";
  if (r === "seller" || r === "vendor") return "seller";
  return "user"; // customer / unknown -> user
}
export function normalizeUser(u) {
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
export async function findUserById(db, id) {
  const o = oid(id);
  if (o) { const u = await db.collection("user").findOne({ _id: o }); if (u) return u; }
  return db.collection("user").findOne({ _id: id });
}
export async function usersById(db, ids) {
  const uniq = [...new Set(ids.map(String).filter(Boolean))];
  const docs = await db.collection("user").find({ _id: { $in: uniq.flatMap((v) => [oid(v), v].filter(Boolean)) } }).toArray();
  return new Map(docs.map((d) => [uidStr(d), normalizeUser(d)]));
}
export async function sellerRatingMap(db, sellerIds) {
  const ids = [...new Set(sellerIds.map(String))];
  if (!ids.length) return new Map();
  const rows = await db.collection("reviews").aggregate([
    { $match: { sellerId: { $in: ids } } },
    { $group: { _id: "$sellerId", avg: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]).toArray();
  return new Map(rows.map((r) => [String(r._id), { rating: Math.round(r.avg * 10) / 10, reviewCount: r.count }]));
}
export async function enrichListings(db, items) {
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
export async function enrichOrders(db, orders) {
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
export async function expireReservations(db, listingId) {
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
export const pageMeta = (req, total) => {
  const p = Math.max(1, Number(req.query.page) || 1);
  const l = Math.min(48, Math.max(1, Number(req.query.limit) || 12));
  return { page: p, limit: l, total, totalPages: Math.max(1, Math.ceil(total / l)) };
};
export function monthlyTrend(col, match) {
  return col.aggregate([
    { $match: match },
    { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, count: { $sum: 1 }, amount: { $sum: { $ifNull: ["$amount", 0] } } } },
    { $sort: { _id: 1 } },
    { $limit: 12 },
  ]).toArray();
}
