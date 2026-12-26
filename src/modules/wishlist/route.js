import { Router } from "express";
import { createWishlistController } from "./controller.js";

export function createWishlistRouter({ verifyToken, verifyUser }) {
  const router = Router();
  const c = createWishlistController();
  router.get("/api/wishlist", verifyToken, verifyUser, c.list);
  router.post("/api/wishlist", verifyToken, verifyUser, c.add);
  router.delete("/api/wishlist/:listingId", verifyToken, verifyUser, c.remove);
  return router;
}
