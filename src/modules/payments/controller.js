import { bad, isPublicListing, normalizeRole, oid } from "../../utils/helpers.js";
import { PaymentModel } from "./model.js";

export function createPaymentsController({ stripe, CLIENT_URL, STRIPE_CURRENCY, RESERVATION_MS }) {
  return {
    async createCheckout(req, res) {
      try {
        if (!stripe) return bad(res, 500, "Stripe is not configured");
        const { listingId, shippingAddress } = req.body;
        if (!listingId || !oid(listingId)) return bad(res, 400, "Valid listingId is required");
        const addr = typeof shippingAddress === "string" ? shippingAddress.trim() : shippingAddress;
        const addrOk = typeof addr === "string" ? addr.length >= 8 : addr && addr.address?.trim() && addr.name?.trim() && addr.phone?.trim();
        if (!addrOk) return bad(res, 400, "Shipping name, phone and address are required");
        const listing = await PaymentModel.findListing(listingId);
        if (!listing || !isPublicListing(listing)) return bad(res, 404, "Listing not found or unavailable");
        if (String(listing.sellerId) === req.dbUserId) return bad(res, 403, "You cannot buy your own listing");
        const seller = await PaymentModel.findSeller(listing.sellerId);
        if (!seller || normalizeRole(seller.role) !== "seller" || seller.sellerStatus !== "approved") return bad(res, 403, "Seller is not an approved seller");
        await PaymentModel.expireReservations(listing._id);
        if (await PaymentModel.findActiveReservation(listing._id)) return bad(res, 409, "This listing is currently reserved by another buyer");
        if (await PaymentModel.findPaidOrder(listing._id)) return bad(res, 409, "This listing has already been sold");
        if (await PaymentModel.findPendingMine(req.dbUserId, listing._id)) return bad(res, 409, "You already have a pending checkout for this listing");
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
        let orderId;
        try {
          orderId = await PaymentModel.createOrder(orderDoc);
        } catch (e) {
          // Unique partial index: another pending reservation won the race.
          if (e?.code === 11000) return bad(res, 409, "This listing is currently reserved by another buyer");
          throw e;
        }
        await PaymentModel.createPayment({
          orderId: String(orderId), transactionId: `pending_${orderId.toString()}`,
          amount, method: "stripe", status: "pending", gatewayResponse: null,
          buyerId: req.dbUserId, sellerId: String(listing.sellerId), listingId: String(listing._id), currency: STRIPE_CURRENCY.toUpperCase(),
          createdAt: now, updatedAt: now,
        });
        // Prefill Checkout from the authenticated buyer's DB profile (never
        // from client-submitted identity). Reuse a stored Stripe Customer;
        // create (once) and store one otherwise. Fall back to
        // customer_email so Checkout still prefills the email.
        const buyer = await PaymentModel.findUserById(req.dbUserId);
        let stripeCustomerId = buyer?.stripeCustomerId || null;
        if (!stripeCustomerId && buyer?.email) {
          try {
            const customer = await stripe.customers.create({
              name: buyer.name || undefined,
              email: buyer.email,
              metadata: { userId: req.dbUserId },
            });
            stripeCustomerId = customer.id;
            await PaymentModel.setStripeCustomerId(req.dbUserId, stripeCustomerId);
          } catch (e) {
            console.error("stripe customer create failed, using customer_email fallback:", e.message);
            stripeCustomerId = null;
          }
        }
        let session;
        try {
          session = await stripe.checkout.sessions.create({
            mode: "payment",
            ...(stripeCustomerId ? { customer: stripeCustomerId } : buyer?.email ? { customer_email: buyer.email } : {}),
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
          await PaymentModel.cancelOrderAndPayment(orderId);
          console.error("stripe session:", e.message);
          return bad(res, 500, "Failed to create checkout session");
        }
        await PaymentModel.setPaymentSession(orderId, session.id);
        res.json({ success: true, url: session.url, sessionId: session.id, orderId: String(orderId) });
      } catch (e) { console.error(e); bad(res, 500, "Failed to create checkout session"); }
    },
    async verify(req, res) {
      try {
        if (!stripe) return bad(res, 500, "Stripe is not configured");
        const { sessionId, orderId } = req.body;
        if (!sessionId) return bad(res, 400, "sessionId is required");
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        if (!session || session.metadata?.buyerId !== req.dbUserId) return bad(res, 403, "Forbidden: session does not belong to you");
        const expectedOrderId = orderId || session.metadata?.orderId;
        if (expectedOrderId && session.metadata?.orderId !== String(expectedOrderId)) return bad(res, 403, "Forbidden: session order mismatch");
        if (session.payment_status !== "paid") return bad(res, 402, "Payment not completed");
        const order = await PaymentModel.findOrderById(session.metadata.orderId);
        if (!order) return bad(res, 404, "Order not found");
        if (String(order.buyerId) !== req.dbUserId) return bad(res, 403, "Forbidden");
        if (session.amount_total !== Math.round(Number(order.amount) * 100)) return bad(res, 400, "Paid amount does not match the order amount");
        if ((session.currency || "").toLowerCase() !== STRIPE_CURRENCY) return bad(res, 400, "Currency does not match the order");
        if (order.paymentStatus === "paid" && order.status !== "pending") {
          return res.json({ success: true, data: await PaymentModel.enrichOrder(order), alreadyVerified: true });
        }
        const txnId = session.payment_intent ? String(session.payment_intent) : session.id;
        const claim = await PaymentModel.claimPaid(order._id, txnId, { sessionId: session.id, paymentIntent: session.payment_intent || null, paymentStatus: session.payment_status });
        if (!claim) {
          const existing = await PaymentModel.findPaymentByOrderId(order._id);
          if (existing?.status === "paid") {
            // A previous attempt claimed the payment but may have stopped
            // before finishing; complete the transitions idempotently.
            await PaymentModel.markOrderConfirmed(order._id);
            await PaymentModel.markListingSold(order.listingId);
            const current = await PaymentModel.findOrderById(order._id);
            return res.json({ success: true, data: await PaymentModel.enrichOrder(current), alreadyVerified: true });
          }
          return bad(res, 409, "Payment record is not pending");
        }
        await PaymentModel.markOrderConfirmed(order._id);
        await PaymentModel.markListingSold(order.listingId);
        const updated = await PaymentModel.findOrderById(order._id);
        res.json({ success: true, data: await PaymentModel.enrichOrder(updated) });
      } catch (e) {
        if (e?.code === 11000) return bad(res, 409, "This transaction has already been recorded");
        console.error("stripe verify:", e.message);
        bad(res, 500, "Failed to verify payment");
      }
    },
    async listMine(req, res) {
      res.json({ success: true, data: await PaymentModel.findByBuyer(req.dbUserId) });
    },
    async adminTransactions(req, res) {
      res.json({ success: true, data: await PaymentModel.findAllTransactions() });
    },
  };
}
