import express from "express";
import cors from "cors";
import "dotenv/config";
import Stripe from "stripe";
import { createAuth } from "./src/auth.js";
import { registerUsers } from "./src/routes/users.js";
import { registerCategories } from "./src/routes/categories.js";
import { registerSellerApplications } from "./src/routes/applications.js";
import { registerListings } from "./src/routes/listings.js";
import { registerWishlist } from "./src/routes/wishlist.js";
import { registerOrders } from "./src/routes/orders.js";
import { registerPayments } from "./src/routes/payments.js";
import { registerReviews } from "./src/routes/reviews.js";
import { registerStats } from "./src/routes/stats.js";
import { registerAdminUsers } from "./src/routes/adminUsers.js";
import { connectToMongoDB } from "./src/db.js";
import { bad } from "./src/helpers.js";

const app = express();
const port = process.env.PORT || 8000;
const CLIENT_URL = ((process.env.CLIENT_URL || "http://localhost:3000").startsWith("http")
  ? process.env.CLIENT_URL
  : `http://${process.env.CLIENT_URL}`
).replace(/\/$/, "");
const STRIPE_CURRENCY = (process.env.STRIPE_CURRENCY || "usd").toLowerCase();
const RESERVATION_MS = 30 * 60 * 1000;

app.use(cors({ origin: CLIENT_URL, credentials: true }));
app.use(express.json());

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const { JWKS, verifyToken, verifyAdmin, verifyUser, verifySeller, verifyApprovedSeller } = createAuth(CLIENT_URL);

// ---------- Health ----------
app.get("/", (req, res) => res.json({ success: true, message: "BikriNest API running" }));
app.get("/api/health", (req, res) => res.json({ success: true, message: "BikriNest API running" }));

registerUsers(app, { verifyToken });

registerCategories(app, { verifyToken, verifyAdmin });

registerSellerApplications(app, { verifyToken, verifyAdmin });

registerListings(app, { verifyToken, verifySeller, verifyApprovedSeller, verifyAdmin, JWKS, CLIENT_URL });

registerWishlist(app, { verifyToken, verifyUser });

registerOrders(app, { verifyToken, verifyUser, verifySeller, verifyAdmin });

registerPayments(app, { verifyToken, verifyUser, verifyAdmin, stripe, CLIENT_URL, STRIPE_CURRENCY, RESERVATION_MS });

registerReviews(app, { verifyToken, verifyUser, verifyAdmin });

registerStats(app, { verifyToken, verifyUser, verifyApprovedSeller, verifyAdmin });

registerAdminUsers(app, { verifyToken, verifyAdmin });

app.use((req, res) => bad(res, 404, "Route not found"));
app.use((err, req, res, next) => { console.error(err); bad(res, 500, "Server error"); });

connectToMongoDB().catch((e) => console.error("Mongo connect failed:", e.message));
if (process.env.VERCEL !== "1") {
  app.listen(port, () => console.log(`Server is running on port ${port}`));
}
export default app;
