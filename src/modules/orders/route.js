import { Router } from "express";
import { createOrdersController } from "./controller.js";

export function createOrdersRouter({ verifyToken, verifyUser, verifyApprovedSeller, verifyAdmin }) {
  const router = Router();
  const c = createOrdersController();
  router.get("/api/orders/my", verifyToken, verifyUser, c.listMine);
  router.get("/api/orders/seller/my", verifyToken, verifyApprovedSeller, c.listSeller);
  router.get("/api/orders/:id", verifyToken, c.getOne);
  router.patch("/api/orders/my/:id/cancel", verifyToken, verifyUser, c.cancelMine);
  router.patch("/api/orders/my/:id/deliver", verifyToken, verifyUser, c.deliverMine);
  router.patch("/api/orders/seller/:id", verifyToken, verifyApprovedSeller, c.sellerUpdate);
  router.get("/api/admin/orders", verifyToken, verifyAdmin, c.adminList);
  router.patch("/api/admin/orders/:id/refund", verifyToken, verifyAdmin, c.adminRefund);
  return router;
}
