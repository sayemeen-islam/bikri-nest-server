import Stripe from "stripe";

export const PORT = process.env.PORT || 8000;
export const CLIENT_URL = ((process.env.CLIENT_URL || "http://localhost:3000").startsWith("http")
  ? process.env.CLIENT_URL
  : `http://${process.env.CLIENT_URL}`
).replace(/\/$/, "");
export const STRIPE_CURRENCY = (process.env.STRIPE_CURRENCY || "bdt").toLowerCase();
export const RESERVATION_MS = 30 * 60 * 1000;
export const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
