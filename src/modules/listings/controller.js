import { jwtVerify } from "jose";
import { CONDITIONS, LISTING_STATUSES, bad, escRe, findUserById, isPublicListing, normalizeRole, oid, pageMeta } from "../../utils/helpers.js";
import { getDb } from "../../config/db.js";
import { ListingModel } from "./model.js";

function validateListingBody(b, partial = false) {
  if (!partial || b.title !== undefined) if (!b.title?.trim()) return "Title is required";
  if (!partial || b.description !== undefined) if (!b.description?.trim()) return "Description is required";
  if (!partial || b.categoryId !== undefined) if (!b.categoryId) return "Category is required";
  if (!partial || b.condition !== undefined) if (!CONDITIONS.includes(b.condition)) return "Valid condition is required";
  if (!partial || b.price !== undefined) if (!(Number(b.price) > 0)) return "Valid price is required";
  if (!partial || b.location !== undefined) if (!b.location?.trim()) return "Location is required";
  if (!partial || b.images !== undefined) if (!Array.isArray(b.images) || !b.images.length) return "At least one image is required";
  return null;
}

export function createListingsController({ JWKS, CLIENT_URL }) {
  async function ownListing(req, res) {
    const item = await ListingModel.findById(req.params.id);
    if (!item) { bad(res, 404, "Listing not found"); return null; }
    if (String(item.sellerId) !== req.dbUserId && req.user.role !== "admin") { bad(res, 403, "Forbidden: not your listing"); return null; }
    return item;
  }

  return {
    async search(req, res) {
      try {
        const { search = "", category = "", condition = "", location = "", sortBy = "newest", order = "desc", featured = "" } = req.query;
        const q = { status: { $in: ["approved", "active"] }, isActive: { $ne: false } };
        if (search) {
          // Word-boundary matching (with optional plural) so "phone" does not
          // match "headphone", plus category-name matching so e.g. "phone"
          // also finds Mobile Phones listings like Samsung Galaxy.
          const terms = search.trim().split(/\s+/).filter(Boolean).slice(0, 6);
          const termRe = (t) => {
            const base = t.endsWith("s") && t.length > 3 ? t.slice(0, -1) : t;
            return `\\b${escRe(base)}s?\\b`;
          };
          const anyTerm = terms.map(termRe).join("|");
          const catIds = await ListingModel.findCategoryIdsMatching({ $regex: anyTerm, $options: "i" });
          q.$or = [
            { title: { $regex: anyTerm, $options: "i" } },
            { description: { $regex: anyTerm, $options: "i" } },
            ...(catIds.length ? [{ categoryId: { $in: catIds } }] : []),
          ];
        }
        if (category) {
          if (oid(category)) q.categoryId = String(category);
          else {
            const cat = await ListingModel.findCategoryByName({ $regex: `^${escRe(category)}$`, $options: "i" });
            q.categoryId = cat ? String(cat._id) : "__none__";
          }
        }
        if (condition && CONDITIONS.includes(condition)) q.condition = condition;
        if (location) q.location = { $regex: escRe(location), $options: "i" };
        if (req.query.minPrice !== undefined || req.query.maxPrice !== undefined) {
          q.price = {};
          const mn = Number(req.query.minPrice), mx = Number(req.query.maxPrice);
          if (Number.isFinite(mn) && req.query.minPrice !== "") q.price.$gte = mn;
          if (Number.isFinite(mx) && req.query.maxPrice !== "") q.price.$lte = mx;
          if (!Object.keys(q.price).length) delete q.price;
        }
        let sort = { createdAt: -1 };
        if (sortBy === "price") sort = { price: order === "asc" ? 1 : -1 };
        else if (sortBy === "popular") sort = { views: -1, createdAt: -1 };
        if (featured) { q.isFeatured = true; sort = { isFeatured: -1, createdAt: -1 }; }
        const meta = pageMeta(req, 0);
        const { items, total } = await ListingModel.searchPublic(q, sort, meta.page, meta.limit);
        meta.total = total;
        meta.totalPages = Math.max(1, Math.ceil(total / meta.limit));
        res.json({ success: true, data: items, pagination: meta });
      } catch (e) { console.error(e); bad(res, 500, "Failed to load listings"); }
    },
    async listMine(req, res) {
      res.json({ success: true, data: await ListingModel.findBySeller(req.dbUserId) });
    },
    async create(req, res) {
      try {
        const err = validateListingBody(req.body); if (err) return bad(res, 400, err);
        const cat = await ListingModel.findCategoryById(req.body.categoryId);
        if (!cat || cat.isActive === false) return bad(res, 400, "Valid active category is required");
        const doc = {
          title: req.body.title.trim(), description: req.body.description.trim(),
          images: req.body.images.filter((x) => typeof x === "string" && x),
          price: Number(req.body.price), categoryId: String(cat._id), categoryName: cat.name,
          condition: req.body.condition, location: req.body.location.trim(),
          sellerId: req.dbUserId, status: "pending", isFeatured: false, isActive: true, views: 0,
          createdAt: new Date(), updatedAt: new Date(),
        };
        if (!doc.images.length) return bad(res, 400, "At least one image is required");
        const one = await ListingModel.create(doc);
        res.status(201).json({ success: true, data: one });
      } catch (e) { console.error(e); bad(res, 500, "Failed to create listing"); }
    },
    async update(req, res) {
      const item = await ownListing(req, res); if (!item) return;
      if (item.status === "sold") return bad(res, 400, "Sold listings cannot be edited");
      const err = validateListingBody(req.body, true); if (err) return bad(res, 400, err);
      const set = { updatedAt: new Date() };
      for (const k of ["title", "description", "location"]) if (req.body[k] !== undefined) set[k] = String(req.body[k]).trim();
      if (req.body.price !== undefined) set.price = Number(req.body.price);
      if (req.body.condition !== undefined) set.condition = req.body.condition;
      if (req.body.images !== undefined) set.images = req.body.images.filter((x) => typeof x === "string" && x);
      if (typeof req.body.isActive === "boolean") set.isActive = req.body.isActive;
      if (req.body.categoryId !== undefined) {
        const cat = await ListingModel.findCategoryById(req.body.categoryId);
        if (!cat) return bad(res, 400, "Valid category is required");
        set.categoryId = String(cat._id); set.categoryName = cat.name;
      }
      const substantive = ["title", "description", "price", "location", "images", "categoryId", "condition"].some((k) => req.body[k] !== undefined);
      if (substantive && item.status === "approved") set.status = "pending";
      const one = await ListingModel.update(item._id, set);
      res.json({ success: true, data: one });
    },
    async remove(req, res) {
      const item = await ownListing(req, res); if (!item) return;
      await ListingModel.deleteById(item._id);
      res.json({ success: true, message: "Listing deleted" });
    },
    async detail(req, res) {
      try {
        if (!oid(req.params.id)) return bad(res, 404, "Listing not found");
        let item = await ListingModel.findByObjectId(oid(req.params.id));
        if (!item) return bad(res, 404, "Listing not found");
        let requesterId = null, requesterRole = null, hasPurchased = false, wishlistedSold = false;
        const token = (req.headers.authorization || "").replace("Bearer ", "");
        if (token) {
          try {
            const { payload } = await jwtVerify(token, JWKS, { issuer: CLIENT_URL, audience: CLIENT_URL });
            requesterId = String(payload.sub);
            const u = await findUserById(await getDb(), payload.sub);
            requesterRole = u ? normalizeRole(u.role) : null;
            if (u && !isPublicListing(item)) {
              // Buyers keep access to details of products they purchased
              // (now sold), and wishlisted users can still open a sold
              // product they saved. Pending/rejected stay owner/admin-only.
              hasPurchased = Boolean(await ListingModel.findPaidOrderForBuyer(requesterId, item._id));
              wishlistedSold = item.status === "sold" && (u.wishlist || []).map(String).includes(String(item._id));
            }
          } catch { /* anonymous view */ }
        }
        const privileged = requesterId && (requesterId === String(item.sellerId) || requesterRole === "admin" || hasPurchased || wishlistedSold);
        if (!isPublicListing(item) && !privileged) return bad(res, 404, "Listing not found");
        if (isPublicListing(item) && !privileged) {
          await ListingModel.incrementViews(item._id);
          item = await ListingModel.findByObjectId(item._id);
        }
        res.json({ success: true, data: await ListingModel.enrichOne(item) });
      } catch (e) { console.error(e); bad(res, 500, "Failed to load listing"); }
    },
    async adminList(req, res) {
      const { search = "", category = "", status = "" } = req.query;
      const q = {};
      if (search) q.title = { $regex: escRe(search), $options: "i" };
      if (category) q.categoryId = oid(category) ? String(category) : category;
      if (status) q.status = status;
      res.json({ success: true, data: await ListingModel.findAdmin(q) });
    },
    async adminUpdate(req, res) {
      const item = await ListingModel.findById(req.params.id);
      if (!item) return bad(res, 404, "Listing not found");
      const set = { updatedAt: new Date() };
      if (req.body.status !== undefined) {
        if (!LISTING_STATUSES.includes(req.body.status)) return bad(res, 400, "Invalid status");
        set.status = req.body.status;
      }
      if (typeof req.body.isFeatured === "boolean") set.isFeatured = req.body.isFeatured;
      if (typeof req.body.isActive === "boolean") set.isActive = req.body.isActive;
      const one = await ListingModel.update(item._id, set);
      res.json({ success: true, data: one });
    },
    async adminRemove(req, res) {
      const r = await ListingModel.deleteById(oid(req.params.id) || req.params.id);
      if (!r.deletedCount) return bad(res, 404, "Listing not found");
      res.json({ success: true, message: "Listing deleted" });
    },
  };
}
