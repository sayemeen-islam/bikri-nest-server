import { Router } from "express";
import { createUsersController } from "./controller.js";

export function createUsersRouter({ verifyToken }) {
  const router = Router();
  const controller = createUsersController();
  router.get("/api/users/me", verifyToken, controller.getMe);
  router.patch("/api/users/me", verifyToken, controller.updateMe);
  return router;
}
