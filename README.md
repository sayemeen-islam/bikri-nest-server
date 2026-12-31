# BikriNest API

Express business API for the BikriNest community buy & sell marketplace.
Authentication (Better Auth, Google OAuth, JWT issuing) lives in the web
app; this service verifies those JWTs with `jose` and enforces roles,
ownership, payments, and analytics against MongoDB.

## Run locally

```bash
cd api
npm install
cp .env.example .env   # fill in values (never commit .env)
npm start              # http://localhost:8000
```

Seed/reset marketplace data from the web repo: `node --env-file=.env scripts/seed.mjs` (in `web/`).

## Environment variables (names only)

Backend `api/.env`:

```
MONGODB_URI=
MONGODB_DB_NAME=BikriNest
CLIENT_URL=            # deployed web origin; also the JWT issuer/audience + JWKS base
STRIPE_SECRET_KEY=     # server-side only — never expose to the frontend
STRIPE_CURRENCY=bdt    # optional; defaults to BDT (listing prices are BDT major units)
PORT=8000              # optional
```

`CLIENT_URL` must be the exact web origin issuing tokens (no trailing path),
e.g. `http://localhost:3000` locally or the production web URL. CORS allows
only this origin (with credentials).

## Architecture

```
index.js                    wiring: CORS, Stripe client, auth factory, router mounting
src/config/db.js            cached MongoClient singleton + index creation
src/config/app.js           CLIENT_URL, currency, reservation window, Stripe client
src/middleware/auth.js      Jose/JWKS verification + verifyToken/role middleware
src/utils/helpers.js        user normalization, enrichment joins, pagination, trends
src/modules/<feature>/      model.js (MongoDB queries), controller.js (req/res),
                            route.js (endpoint definitions) per feature:
                            users, categories, applications, listings, wishlist,
                            orders, payments, reviews, stats, admin
```

Lint: `npm run lint` (ESLint flat config in `eslint.config.mjs`).

Business logic stays in Express (marketplace APIs live here; the only Next.js
API route besides Better Auth is the AI chat route, which calls into this API).

### MongoDB collections

| Collection | Purpose |
| --- | --- |
| `user` | Better Auth users (singular name is the adapter convention) plus marketplace fields: `role`, `sellerStatus`, `businessName/Description`, `phone`, `address`, `isBanned`, `wishlist`, `stripeCustomerId` |
| `categories` | Product categories (`name` unique, description, image, `isActive`) |
| `listings` | Marketplace listings: title, description, images, price (BDT), `categoryId`, condition, location, `sellerId`, status (`pending/approved/rejected/sold`), `isFeatured`, views |
| `orders` | Purchases: `buyerId`, `sellerId`, `listingId` (+ title/image snapshots), amount, separate order `status` and `paymentStatus`, shipping address |
| `payments` | Stripe records: `orderId`, unique `transactionId`, amount, method, status, gateway response |
| `reviews` | One review per order (unique `orderId`): reviewer, seller, listing, rating 1–5, comment |
| `sellerApplications` | Seller applications: business info, NID/document info (admin-only), status, reviewer + review date |

The assignment heading mentions 8 collections but explicitly lists these 7
business collections; no eighth collection was invented. Better Auth also
maintains its internal `account`/`session`/`jwks`/`verification` collections.
Key indexes are created at startup in `src/config/db.js` (seller/category/
status/price/views on listings, buyer/seller on orders, unique transaction
and review-order indexes). Payment records in this database come only from
real Stripe checkouts — the seed creates none.

## Key endpoints

| Area | Endpoints |
| --- | --- |
| Health | `GET /`, `GET /api/health` |
| Users | `GET/PATCH /api/users/me` (protected fields are never client-writable) |
| Categories | `GET /api/categories`, admin CRUD under `/api/admin/categories` |
| Seller applications | `POST /api/seller-applications`, `GET /api/seller-applications/me`, admin list + `PATCH /api/admin/seller-applications/:id` |
| Listings | `GET /api/listings` (search/filter/sort/paginate), `GET /api/listings/:id`, seller CRUD (`POST /api/listings`, `GET /api/listings/seller/my`, `PATCH/DELETE /api/listings/:id`), admin moderation under `/api/admin/listings` |
| Wishlist | `GET /api/wishlist`, `POST /api/wishlist`, `DELETE /api/wishlist/:listingId` |
| Orders | `POST /api/orders` (creates the pending order via the checkout flow below), `GET /api/orders/my`, `GET /api/orders/seller/my`, `GET /api/orders/:id`, buyer cancel/deliver, seller ship, admin list + refund |
| Payments | `POST /api/payments/create-checkout-session`, `POST /api/payments/verify`, `GET /api/payments/my`, admin transactions |
| Reviews | `POST /api/reviews`, `GET /api/reviews/my`, `GET /api/reviews/seller/:sellerId`, admin list/delete |
| Stats | `GET /api/stats/user`, `/api/stats/seller`, `/api/stats/admin` (MongoDB aggregations) |
| Admin users | `GET /api/admin/users`, `PATCH /api/admin/users/:id` (ban, promote) |

Responses are `{ success, data, pagination? }` or `{ success:false, message }`
with 400/401/403/404/409/500 as appropriate.

## Advanced search

`GET /api/listings?search=&category=&condition=&location=&minPrice=&maxPrice=&sortBy=price|newest|popular&order=asc|desc&page=&limit=`

Implemented entirely with MongoDB queries: word-boundary (optional-plural)
regex `$or` over title, description, **and category name** (matching category
ids are included via `categoryId $in`), so `phone` finds Mobile Phones
listings without matching `headphone`; category filter by id or exact name,
condition equality, location regex, `$gte/$lte` price range, sorts, and
`skip/limit` pagination returning `{ page, limit, total, totalPages }`. Only
approved/available listings are returned to the public; view counts increment
atomically on public detail views. Owners/admins (and buyers who purchased a
now-sold listing) can also read a non-public listing by id with a valid token.

## JWT verification & authorization

The web app's Better Auth JWT plugin issues 15-minute tokens
(issuer = audience = `CLIENT_URL`). This API verifies them with `jose`
against `${CLIENT_URL}/api/auth/jwks`:

- 401 — missing, malformed, expired, or wrong-issuer/audience token
- 403 — valid token but insufficient role, banned account, non-owner,
  pending (unapproved) seller attempting seller actions, self-purchase, etc.

Roles: `admin`, `user` (buyer), `seller`. `verifyUser` admits buyers **and**
sellers (sellers can buy); `verifyApprovedSeller` additionally requires
`sellerStatus: "approved"`. Ownership is re-checked per resource.

## Payments (no webhooks)

`POST /api/payments/create-checkout-session` (authenticated buyer) reads the
listing price from MongoDB (never the client), creates a pending
order + payment with a 30-minute reservation, and opens a dynamic
`price_data` Stripe Checkout Session. A second buyer is blocked (409) while
reserved; expired reservations are released lazily on the next attempt.

After Stripe redirects back, `POST /api/payments/verify` re-retrieves the
session with the server secret key and checks buyer metadata, order id,
`payment_status`, amount (`amount_total`), and currency before atomically
marking payment `paid`, order `confirmed`, and listing `sold`.
Duplicate verification is idempotent; unpaid/cancelled sessions never
confirm an order. Payment record `transactionId` is unique. At most one
unpaid pending reservation per listing is enforced by a partial unique index
plus a 409 on contention. Checkout sessions are associated with a reusable
Stripe Customer built from the buyer's server-side profile (name/email),
falling back to `customer_email`.

Stripe test mode: card `4242 4242 4242 4242`, any future expiry/CVC.
In production use live keys and ensure the account supports
`STRIPE_CURRENCY` (default `bdt`; listing prices are stored as BDT major units and converted ×100 to Stripe minor units).

## Analytics

All dashboard figures use aggregation pipelines (`$match`, `$group`,
`$dateToString` monthly trends): buyer spend from paid orders, seller
revenue/pending-shipments/monthly sales, and admin totals, monthly
revenue/order/listing trends, listing status distribution, seller
application counts, and popular categories. Revenue counts only verified
paid orders/payments — no fabricated revenue.

## AI shopping assistant (integration)

Gemini is **not** called from this API. The web app's server route
(`POST /api/chat` in the `web/` repo) verifies the Better Auth session,
parses the shopper's request, and retrieves real approved listings and the
active category list from this API (`GET /api/listings`, `GET /api/categories`)
before asking Gemini to explain only those retrieved results. This API's
word-boundary/category search and public-visibility rules are therefore the
grounding layer for the assistant; no private user/order/payment data is
ever sent to it.

## Deployment

- Live API URL: https://bikri-nest-server.vercel.app
- Server repository: https://github.com/sayemeen-islam/bikri-nest-server
- Client repository: https://github.com/sayemeen-islam/bikri-nest (live at https://bikri-nest.vercel.app)

Deployed as a Vercel Node function (`vercel.json` routes all paths to
`index.js`) or any Node host (`npm start`). Set the environment variables
above in the host; `CLIENT_URL` must be the production web URL so JWT
verification and CORS match. The MongoDB client is a cached singleton and
is never closed per-request. Do not commit `.env` or any secret.
