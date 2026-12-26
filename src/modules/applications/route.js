import { Router } from "express";
import { createApplicationsController } from "./controller.js";

export function createApplicationsRouter({ verifyToken, verifyAdmin }) {
  const router = Router();
  const c = createApplicationsController();
  router.post("/api/seller-applications", verifyToken, c.submit);
  router.get("/api/seller-applications/me", verifyToken, c.getMine);
  router.get("/api/admin/seller-applications", verifyToken, verifyAdmin, c.listAdmin);
  router.patch("/api/admin/seller-applications/:id", verifyToken, verifyAdmin, c.review);
  return router;
}
