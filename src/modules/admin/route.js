import { Router } from "express";
import { createAdminUsersController } from "./controller.js";

export function createAdminUsersRouter({ verifyToken, verifyAdmin }) {
  const router = Router();
  const c = createAdminUsersController();
  router.get("/api/admin/users", verifyToken, verifyAdmin, c.list);
  router.patch("/api/admin/users/:id", verifyToken, verifyAdmin, c.update);
  return router;
}
