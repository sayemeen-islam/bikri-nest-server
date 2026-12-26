import { Router } from "express";
import { createCategoriesController } from "./controller.js";

export function createCategoriesRouter({ verifyToken, verifyAdmin }) {
  const router = Router();
  const c = createCategoriesController();
  router.get("/api/categories", c.listActive);
  router.get("/api/categories/:id", c.getOne);
  router.get("/api/admin/categories", verifyToken, verifyAdmin, c.listAll);
  router.post("/api/admin/categories", verifyToken, verifyAdmin, c.create);
  router.patch("/api/admin/categories/:id", verifyToken, verifyAdmin, c.update);
  router.delete("/api/admin/categories/:id", verifyToken, verifyAdmin, c.remove);
  return router;
}
