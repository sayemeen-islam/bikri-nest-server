import { bad, normalizeUser } from "../../utils/helpers.js";
import { UserModel } from "./model.js";

export function createUsersController() {
  return {
    getMe(req, res) {
      res.json({ success: true, data: req.user });
    },
    async updateMe(req, res) {
      const allowed = {};
      if (typeof req.body.name === "string" && req.body.name.trim()) allowed.name = req.body.name.trim();
      if (typeof req.body.image === "string") allowed.image = req.body.image;
      if (typeof req.body.phone === "string") allowed.phone = req.body.phone.trim();
      if (typeof req.body.address === "string") allowed.address = req.body.address.trim();
      if ((req.user.role === "seller" || req.user.sellerStatus === "pending") && typeof req.body.businessName === "string") allowed.businessName = req.body.businessName.trim();
      if ((req.user.role === "seller" || req.user.sellerStatus === "pending") && typeof req.body.businessDescription === "string") allowed.businessDescription = req.body.businessDescription.trim();
      if (!Object.keys(allowed).length) return bad(res, 400, "Nothing to update");
      const user = await UserModel.updateProfile(req.dbUserId, allowed);
      res.json({ success: true, data: normalizeUser(user) });
    },
  };
}
