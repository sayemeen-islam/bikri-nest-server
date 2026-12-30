import { bad, escRe, normalizeUser, uidStr } from "../../utils/helpers.js";
import { AdminUserModel } from "./model.js";

export function createAdminUsersController() {
  return {
    async list(req, res) {
      const { search = "", role = "" } = req.query;
      const q = {};
      if (role) q.role = role === "user" ? { $in: ["user", "customer", null] } : role === "seller" ? { $in: ["seller", "vendor"] } : role;
      if (search) q.$or = [{ name: { $regex: escRe(search), $options: "i" } }, { email: { $regex: escRe(search), $options: "i" } }];
      res.json({ success: true, data: await AdminUserModel.findAll(q) });
    },
    async update(req, res) {
      const target = await AdminUserModel.findById(req.params.id);
      if (!target) return bad(res, 404, "User not found");
      const targetId = uidStr(target);
      if (targetId === req.dbUserId && req.body.isBanned === true) return bad(res, 400, "You cannot ban your own account");
      if (targetId === req.dbUserId && req.body.role && req.body.role !== "admin") return bad(res, 400, "You cannot demote your own admin account");
      const set = { updatedAt: new Date() };
      if (typeof req.body.isBanned === "boolean") { set.isBanned = req.body.isBanned; set.isBlocked = req.body.isBanned; }
      if (req.body.role !== undefined) {
        if (!["admin", "user", "seller"].includes(req.body.role)) return bad(res, 400, "Invalid role");
        set.role = req.body.role;
        if (req.body.role === "seller" && !req.body.sellerStatus) set.sellerStatus = "approved";
        if (req.body.role === "user" && !req.body.sellerStatus) set.sellerStatus = null;
      }
      if (req.body.sellerStatus !== undefined) {
        if (![null, "pending", "approved", "rejected"].includes(req.body.sellerStatus)) return bad(res, 400, "Invalid sellerStatus");
        set.sellerStatus = req.body.sellerStatus;
      }
      await AdminUserModel.update(target._id, set);
      if (set.sellerStatus === "approved" || set.sellerStatus === "rejected") {
        await AdminUserModel.syncPendingApplication(targetId, set.sellerStatus, req.dbUserId);
      }
      const updated = await AdminUserModel.findById(targetId);
      res.json({ success: true, data: normalizeUser(updated) });
    },
  };
}
