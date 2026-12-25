import { getDb } from "../db.js";
import { bad, oid, escRe, enrichOrders } from "../helpers.js";

export function registerOrders(app, { verifyToken, verifyUser, verifySeller, verifyAdmin }) {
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
}
