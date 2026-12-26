import { getDb } from "../../config/db.js";
import { enrichOrders, oid } from "../../utils/helpers.js";

const col = async () => (await getDb()).collection("orders");

export const OrderModel = {
  async findByBuyer(buyerId) {
    const db = await getDb();
    const orders = await db.collection("orders").find({ buyerId }).sort({ createdAt: -1 }).toArray();
    return enrichOrders(db, orders);
  },
  async findBySeller(sellerId) {
    const db = await getDb();
    const orders = await db.collection("orders").find({ sellerId }).sort({ createdAt: -1 }).toArray();
    return enrichOrders(db, orders);
  },
  async findById(id) {
    return (await col()).findOne({ _id: oid(id) || id });
  },
  async enrichOne(order) {
    const [one] = await enrichOrders(await getDb(), [order]);
    return one;
  },
  async updateStatus(id, set) {
    await (await col()).updateOne({ _id: id }, { $set: set });
    return this.findById(id);
  },
  async failPendingPayment(orderId, now) {
    const db = await getDb();
    await db.collection("payments").updateOne({ orderId: String(orderId), status: "pending" }, { $set: { status: "failed", updatedAt: now } });
  },
  async findAdmin(q) {
    const db = await getDb();
    const orders = await db.collection("orders").find(q).sort({ createdAt: -1 }).limit(200).toArray();
    return enrichOrders(db, orders);
  },
  async applyRefund(order) {
    const db = await getDb();
    const now = new Date();
    await db.collection("orders").updateOne({ _id: order._id }, { $set: { status: "refunded", paymentStatus: "refunded", updatedAt: now } });
    await db.collection("payments").updateOne({ orderId: String(order._id) }, { $set: { status: "refunded", updatedAt: now } });
    await db.collection("listings").updateOne({ _id: oid(order.listingId), status: "sold" }, { $set: { status: "approved", updatedAt: now } });
    return this.findById(order._id);
  },
};
