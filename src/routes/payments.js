import { getDb } from "../db.js";
import {
  oid, bad, isPublicListing, normalizeRole, findUserById,
  usersById, enrichOrders, expireReservations,
} from "../helpers.js";

export function registerPayments(app, { verifyToken, verifyUser, verifyAdmin, stripe, CLIENT_URL, STRIPE_CURRENCY, RESERVATION_MS }) {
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
}
