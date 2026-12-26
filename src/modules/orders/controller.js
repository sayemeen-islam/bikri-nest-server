import { bad, oid } from "../../utils/helpers.js";
import { OrderModel } from "./model.js";

export function createOrdersController() {
  return {
    async listMine(req, res) {
      res.json({ success: true, data: await OrderModel.findByBuyer(req.dbUserId) });
    },
    async listSeller(req, res) {
      res.json({ success: true, data: await OrderModel.findBySeller(req.dbUserId) });
    },
    async getOne(req, res) {
      const order = await OrderModel.findById(req.params.id);
      if (!order) return bad(res, 404, "Order not found");
      const involved = [String(order.buyerId), String(order.sellerId)].includes(req.dbUserId) || req.user.role === "admin";
      if (!involved) return bad(res, 403, "Forbidden");
      res.json({ success: true, data: await OrderModel.enrichOne(order) });
    },
    async cancelMine(req, res) {
      const order = await OrderModel.findById(req.params.id);
      if (!order) return bad(res, 404, "Order not found");
      if (String(order.buyerId) !== req.dbUserId) return bad(res, 403, "Forbidden");
      if (!(order.status === "pending" && order.paymentStatus === "unpaid")) return bad(res, 400, "Only unpaid pending orders can be cancelled");
      const now = new Date();
      const updated = await OrderModel.updateStatus(order._id, { status: "cancelled", updatedAt: now });
      await OrderModel.failPendingPayment(order._id, now);
      res.json({ success: true, data: await OrderModel.enrichOne(updated) });
    },
    async deliverMine(req, res) {
      const order = await OrderModel.findById(req.params.id);
      if (!order) return bad(res, 404, "Order not found");
      if (String(order.buyerId) !== req.dbUserId) return bad(res, 403, "Forbidden");
      if (order.status !== "shipped" || order.paymentStatus !== "paid") return bad(res, 400, "Only shipped paid orders can be marked delivered");
      const updated = await OrderModel.updateStatus(order._id, { status: "delivered", updatedAt: new Date() });
      res.json({ success: true, data: await OrderModel.enrichOne(updated) });
    },
    async sellerUpdate(req, res) {
      const { status } = req.body;
      if (status !== "shipped") return bad(res, 400, "Sellers can only mark orders as shipped");
      const order = await OrderModel.findById(req.params.id);
      if (!order) return bad(res, 404, "Order not found");
      if (String(order.sellerId) !== req.dbUserId) return bad(res, 403, "Forbidden");
      if (order.status !== "confirmed" || order.paymentStatus !== "paid") return bad(res, 400, "Only confirmed paid orders can be shipped");
      const updated = await OrderModel.updateStatus(order._id, { status: "shipped", updatedAt: new Date() });
      res.json({ success: true, data: await OrderModel.enrichOne(updated) });
    },
    async adminList(req, res) {
      const { status = "", paymentStatus = "", search = "" } = req.query;
      const q = {};
      if (status) q.status = status;
      if (paymentStatus) q.paymentStatus = paymentStatus;
      if (search) q._id = oid(search) || search;
      let orders = await OrderModel.findAdmin(q);
      if (search && !oid(search)) {
        const s = search.toLowerCase();
        orders = orders.filter((o) => o._id.includes(search) || (o.buyer?.name || "").toLowerCase().includes(s) || (o.buyer?.email || "").toLowerCase().includes(s));
      }
      res.json({ success: true, data: orders });
    },
    async adminRefund(req, res) {
      const order = await OrderModel.findById(req.params.id);
      if (!order) return bad(res, 404, "Order not found");
      if (order.paymentStatus !== "paid") return bad(res, 400, "Only paid orders can be refunded");
      const updated = await OrderModel.applyRefund(order);
      res.json({ success: true, data: await OrderModel.enrichOne(updated), message: "Order marked refunded in the marketplace records (process the Stripe refund in Dashboard if required)" });
    },
  };
}
