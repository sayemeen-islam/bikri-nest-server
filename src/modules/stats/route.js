import { Router } from "express";
import { createStatsController } from "./controller.js";

export function createStatsRouter({ verifyToken, verifyUser, verifyApprovedSeller, verifyAdmin }) {
  const router = Router();
  const c = createStatsController();
  router.get("/api/stats/user", verifyToken, verifyUser, c.buyer);
  router.get("/api/stats/seller", verifyToken, verifyApprovedSeller, c.seller);
  router.get("/api/stats/admin", verifyToken, verifyAdmin, c.admin);
  return router;
}
