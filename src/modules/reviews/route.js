import { Router } from "express";
import { createReviewsController } from "./controller.js";

export function createReviewsRouter({ verifyToken, verifyUser, verifyAdmin }) {
  const router = Router();
  const c = createReviewsController();
  router.post("/api/reviews", verifyToken, verifyUser, c.create);
  router.get("/api/reviews/my", verifyToken, verifyUser, c.listMine);
  router.get("/api/reviews/seller/:sellerId", c.listBySeller);
  router.get("/api/admin/reviews", verifyToken, verifyAdmin, c.adminList);
  router.delete("/api/admin/reviews/:id", verifyToken, verifyAdmin, c.adminRemove);
  return router;
}
