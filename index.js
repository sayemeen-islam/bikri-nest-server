import express from "express";
import cors from "cors";
import "dotenv/config";
import { createAuth } from "./src/middleware/auth.js";
import { PORT, CLIENT_URL, STRIPE_CURRENCY, RESERVATION_MS, stripe } from "./src/config/app.js";
import { createUsersRouter } from "./src/modules/users/route.js";
import { createCategoriesRouter } from "./src/modules/categories/route.js";
import { createApplicationsRouter } from "./src/modules/applications/route.js";
import { createListingsRouter } from "./src/modules/listings/route.js";
import { createWishlistRouter } from "./src/modules/wishlist/route.js";
import { createOrdersRouter } from "./src/modules/orders/route.js";
import { createPaymentsRouter } from "./src/modules/payments/route.js";
import { createReviewsRouter } from "./src/modules/reviews/route.js";
import { createStatsRouter } from "./src/modules/stats/route.js";
import { createAdminUsersRouter } from "./src/modules/admin/route.js";
import { connectToMongoDB } from "./src/config/db.js";
import { bad } from "./src/utils/helpers.js";

const app = express();

app.use(cors({ origin: CLIENT_URL, credentials: true }));
app.use(express.json());

const { JWKS, verifyToken, verifyAdmin, verifyUser, verifySeller, verifyApprovedSeller } = createAuth(CLIENT_URL);

// ---------- Health ----------
app.get("/", (req, res) => res.json({ success: true, message: "BikriNest API running" }));
app.get("/api/health", (req, res) => res.json({ success: true, message: "BikriNest API running" }));

app.use(createUsersRouter({ verifyToken }));
app.use(createCategoriesRouter({ verifyToken, verifyAdmin }));

app.use(createApplicationsRouter({ verifyToken, verifyAdmin }));

app.use(createListingsRouter({ verifyToken, verifySeller, verifyApprovedSeller, verifyAdmin, JWKS, CLIENT_URL }));

app.use(createWishlistRouter({ verifyToken, verifyUser }));
app.use(createOrdersRouter({ verifyToken, verifyUser, verifySeller, verifyAdmin }));

app.use(createPaymentsRouter({ verifyToken, verifyUser, verifyAdmin, stripe, CLIENT_URL, STRIPE_CURRENCY, RESERVATION_MS }));

app.use(createReviewsRouter({ verifyToken, verifyUser, verifyAdmin }));
app.use(createStatsRouter({ verifyToken, verifyUser, verifyApprovedSeller, verifyAdmin }));
app.use(createAdminUsersRouter({ verifyToken, verifyAdmin }));

app.use((req, res) => bad(res, 404, "Route not found"));
app.use((err, req, res, _next) => { console.error(err); bad(res, 500, "Server error"); });

connectToMongoDB().catch((e) => console.error("Mongo connect failed:", e.message));
if (process.env.VERCEL !== "1") {
  app.listen(PORT, () => console.log(`Server is running on port ${PORT}`));
}
export default app;
