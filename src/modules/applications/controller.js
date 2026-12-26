import { bad, normalizeRole } from "../../utils/helpers.js";
import { ApplicationModel } from "./model.js";

export function createApplicationsController() {
  return {
    async submit(req, res) {
      try {
        const { businessName, businessDescription, nidOrDocument } = req.body;
        if (!businessName?.trim()) return bad(res, 400, "Business name is required");
        if (!businessDescription?.trim()) return bad(res, 400, "Business description is required");
        if (!nidOrDocument?.trim()) return bad(res, 400, "NID or document information is required");
        if (req.user.role === "admin") return bad(res, 403, "Admins cannot apply to be sellers");
        if (req.user.role === "seller" && req.user.sellerStatus === "approved") return bad(res, 409, "You are already an approved seller");
        if (await ApplicationModel.findByUserAndStatus(req.dbUserId, "pending")) return bad(res, 409, "You already have a pending seller application");
        if (await ApplicationModel.findByUserAndStatus(req.dbUserId, "approved")) return bad(res, 409, "You already have an approved seller application");
        const doc = {
          userId: req.dbUserId, businessName: businessName.trim(), businessDescription: businessDescription.trim(),
          nidOrDocument: nidOrDocument.trim(), status: "pending", reviewedBy: null, reviewedAt: null,
          createdAt: new Date(), updatedAt: new Date(),
        };
        const insertedId = await ApplicationModel.create(doc);
        await ApplicationModel.markUserPending(req.dbUserId, doc);
        res.status(201).json({ success: true, data: { ...doc, _id: String(insertedId) } });
      } catch (e) { console.error(e); bad(res, 500, "Failed to submit seller application"); }
    },
    async getMine(req, res) {
      const appDoc = await ApplicationModel.findLatestByUser(req.dbUserId);
      res.json({ success: true, data: appDoc ? { ...appDoc, _id: String(appDoc._id) } : null });
    },
    async listAdmin(req, res) {
      const data = await ApplicationModel.listForAdmin(req.query.status || "", req.query.search || "");
      res.json({ success: true, data });
    },
    async review(req, res) {
      const { status } = req.body;
      if (!["approved", "rejected"].includes(status)) return bad(res, 400, "Invalid status");
      const doc = await ApplicationModel.findById(req.params.id);
      if (!doc) return bad(res, 404, "Application not found");
      if (doc.status !== "pending") return bad(res, 409, "Application already reviewed");
      if (String(doc.userId) === req.dbUserId) return bad(res, 403, "You cannot review your own application");
      const now = await ApplicationModel.markReviewed(doc._id, status, req.dbUserId);
      const user = await ApplicationModel.findUser(doc.userId);
      if (user) {
        const set = { sellerStatus: status, businessName: doc.businessName, businessDescription: doc.businessDescription, updatedAt: now };
        if (status === "approved") set.role = "seller";
        else if (normalizeRole(user.role) === "seller") set.role = "user";
        await ApplicationModel.updateUserFields(user._id, set);
      }
      res.json({ success: true, message: `Seller application ${status}` });
    },
  };
}
