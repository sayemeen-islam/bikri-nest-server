import { bad, isPublicListing, oid } from "../../utils/helpers.js";
import { WishlistModel } from "./model.js";

export function createWishlistController() {
  return {
    async list(req, res) {
      const ids = await WishlistModel.getIds(req.dbUserId);
      res.json({ success: true, data: await WishlistModel.findEnrichedByIds(ids) });
    },
    async add(req, res) {
      const { listingId } = req.body;
      if (!listingId || !oid(listingId)) return bad(res, 400, "Valid listingId is required");
      const item = await WishlistModel.findListing(listingId);
      if (!item || !isPublicListing(item)) return bad(res, 404, "Listing not found or unavailable");
      const data = await WishlistModel.add(req.dbUserId, item._id);
      res.json({ success: true, data, message: "Added to wishlist" });
    },
    async remove(req, res) {
      const data = await WishlistModel.remove(req.dbUserId, req.params.listingId);
      res.json({ success: true, data, message: "Removed from wishlist" });
    },
  };
}
