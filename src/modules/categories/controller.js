import { bad } from "../../utils/helpers.js";
import { CategoryModel } from "./model.js";

const serialize = (c) => ({ ...c, _id: String(c._id) });

export function createCategoriesController() {
  return {
    async listActive(req, res) {
      try {
        const cats = await CategoryModel.findActive();
        res.json({ success: true, data: cats.map(serialize) });
      } catch (e) { console.error(e); bad(res, 500, "Failed to load categories"); }
    },
    async getOne(req, res) {
      const cat = await CategoryModel.findById(req.params.id);
      if (!cat) return bad(res, 404, "Category not found");
      res.json({ success: true, data: serialize(cat) });
    },
    async listAll(req, res) {
      const data = await CategoryModel.findAllWithCounts();
      res.json({ success: true, data });
    },
    async create(req, res) {
      if (!req.body.name?.trim()) return bad(res, 400, "Category name is required");
      const doc = { name: req.body.name.trim(), description: req.body.description?.trim() || "", image: req.body.image || "", isActive: req.body.isActive !== false, createdAt: new Date(), updatedAt: new Date() };
      try {
        const data = await CategoryModel.create(doc);
        res.status(201).json({ success: true, data });
      } catch { bad(res, 409, "A category with this name already exists"); }
    },
    async update(req, res) {
      const cat = await CategoryModel.findById(req.params.id);
      if (!cat) return bad(res, 404, "Category not found");
      const set = { updatedAt: new Date() };
      if (req.body.name !== undefined) set.name = String(req.body.name).trim();
      if (req.body.description !== undefined) set.description = String(req.body.description);
      if (req.body.image !== undefined) set.image = String(req.body.image);
      if (typeof req.body.isActive === "boolean") set.isActive = req.body.isActive;
      try {
        await CategoryModel.update(cat._id, set);
      } catch { return bad(res, 409, "A category with this name already exists"); }
      res.json({ success: true, data: { ...set, _id: String(cat._id) } });
    },
    async remove(req, res) {
      const cat = await CategoryModel.findById(req.params.id);
      if (!cat) return bad(res, 404, "Category not found");
      const n = await CategoryModel.countListings(cat._id);
      if (n > 0) return bad(res, 409, `Category has ${n} listing(s); reassign or remove them first`);
      await CategoryModel.deleteById(cat._id);
      res.json({ success: true, message: "Category deleted" });
    },
  };
}
