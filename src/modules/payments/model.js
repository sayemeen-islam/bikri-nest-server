import { getDb } from "../../config/db.js";
import { enrichOrders, expireReservations, findUserById, oid, usersById } from "../../utils/helpers.js";

export const PaymentModel = {
  async findListing(listingId) {
    return (await getDb()).collection("listings").findOne({ _id: oid(listingId) });
  },
  async findSeller(sellerId) {
    return findUserById(await getDb(), sellerId);
  },
  async findUserById(id) {
    return findUserById(await getDb(), id);
  },
  async setStripeCustomerId(userId, customerId) {
    await (await getDb()).collection("user").updateOne(
      { _id: oid(userId) },
      { $set: { stripeCustomerId: customerId, updatedAt: new Date() } }
    );
  },
  async expireReservations(listingId) {
    return expireReservations(await getDb(), listingId);
  },
  async findActiveReservation(listingId) {
    return (await getDb()).collection("orders").findOne({
      listingId: String(listingId), status: "pending", paymentStatus: "unpaid", expiresAt: { $gt: new Date() },
    });
  },
  async findPaidOrder(listingId) {
    return (await getDb()).collection("orders").findOne({ listingId: String(listingId), paymentStatus: "paid" });
  },
  async findPendingMine(buyerId, listingId) {
    return (await getDb()).collection("orders").findOne({ buyerId, listingId: String(listingId), status: "pending", paymentStatus: "unpaid" });
  },
  async createOrder(doc) {
    const { insertedId } = await (await getDb()).collection("orders").insertOne(doc);
    return insertedId;
  },
  async createPayment(doc) {
    await (await getDb()).collection("payments").insertOne(doc);
  },
  async cancelOrderAndPayment(orderId) {
    const db = await getDb();
    const now = new Date();
    await db.collection("orders").updateOne({ _id: orderId }, { $set: { status: "cancelled", updatedAt: now } });
    await db.collection("payments").updateOne({ orderId: String(orderId) }, { $set: { status: "failed", updatedAt: now } });
  },
  async setPaymentSession(orderId, sessionId) {
    await (await getDb()).collection("payments").updateOne(
      { orderId: String(orderId) },
      { $set: { transactionId: sessionId, stripeSessionId: sessionId, updatedAt: new Date() } }
    );
  },
  async findOrderById(id) {
    return (await getDb()).collection("orders").findOne({ _id: oid(id) });
  },
  async enrichOrder(order) {
    const [one] = await enrichOrders(await getDb(), [order]);
    return one;
  },
  async claimPaid(orderId, txnId, gatewayResponse) {
    return (await getDb()).collection("payments").findOneAndUpdate(
      { orderId: String(orderId), status: "pending" },
      { $set: { status: "paid", transactionId: txnId, gatewayResponse, updatedAt: new Date() } },
      { returnDocument: "after" }
    );
  },
  async findPaymentByOrderId(orderId) {
    return (await getDb()).collection("payments").findOne({ orderId: String(orderId) });
  },
  async markOrderConfirmed(orderId) {
    await (await getDb()).collection("orders").updateOne({ _id: orderId }, { $set: { status: "confirmed", paymentStatus: "paid", updatedAt: new Date() } });
  },
  async markListingSold(listingId) {
    await (await getDb()).collection("listings").updateOne(
      { _id: oid(listingId), status: { $in: ["approved", "active"] } },
      { $set: { status: "sold", updatedAt: new Date() } }
    );
  },
  async findByBuyer(buyerId) {
    const payments = await (await getDb()).collection("payments").find({ buyerId }).sort({ createdAt: -1 }).toArray();
    return payments.map((p) => ({ ...p, _id: String(p._id) }));
  },
  async findAllTransactions() {
    const db = await getDb();
    const txs = await db.collection("payments").find({}).sort({ createdAt: -1 }).limit(200).toArray();
    const people = await usersById(db, [...txs.map((t) => t.buyerId), ...txs.map((t) => t.sellerId)]);
    const orders = await db.collection("orders").find({ _id: { $in: txs.map((t) => oid(t.orderId)).filter(Boolean) } }).toArray();
    const om = new Map(orders.map((o) => [String(o._id), o]));
    return txs.map((t) => ({
      ...t, _id: String(t._id),
      buyer: people.get(String(t.buyerId)) || null,
      seller: people.get(String(t.sellerId)) || null,
      order: om.get(String(t.orderId)) ? { ...om.get(String(t.orderId)), _id: String(t.orderId) } : null,
    }));
  },
};
