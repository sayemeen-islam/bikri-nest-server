import { Router } from "express";
import { createListingsController } from "./controller.js";

export function createListingsRouter({ verifyToken, verifySeller, verifyApprovedSeller, verifyAdmin, JWKS, CLIENT_URL }) {
  const router = Router();
  const c = createListingsController({ JWKS, CLIENT_URL });
  router.get("/api/listings", c.search);
  router.get("/api/listings/seller/my", verifyToken, verifySeller, c.listMine);
  router.post("/api/listings", verifyToken, verifyApprovedSeller, c.create);
  router.patch("/api/listings/:id", verifyToken, verifyApprovedSeller, c.update);
  router.delete("/api/listings/:id", verifyToken, verifySeller, c.remove);
  router.get("/api/listings/:id", c.detail);
  router.get("/api/admin/listings", verifyToken, verifyAdmin, c.adminList);
  router.patch("/api/admin/listings/:id", verifyToken, verifyAdmin, c.adminUpdate);
  router.delete("/api/admin/listings/:id", verifyToken, verifyAdmin, c.adminRemove);
  return router;
}
