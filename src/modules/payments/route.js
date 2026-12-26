import { Router } from "express";
import { createPaymentsController } from "./controller.js";

export function createPaymentsRouter(deps) {
  const router = Router();
  const c = createPaymentsController(deps);
  router.post("/api/payments/create-checkout-session", deps.verifyToken, deps.verifyUser, c.createCheckout);
  router.post("/api/payments/verify", deps.verifyToken, deps.verifyUser, c.verify);
  router.get("/api/payments/my", deps.verifyToken, deps.verifyUser, c.listMine);
  router.get("/api/admin/transactions", deps.verifyToken, deps.verifyAdmin, c.adminTransactions);
  return router;
}
