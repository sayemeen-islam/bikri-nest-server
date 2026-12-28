import { MongoClient } from "mongodb";

export const DB_NAME = process.env.MONGODB_DB_NAME || "BikriNest";

// ---------- MongoDB: cached singleton client ----------
// One client per process, connect() promise shared across concurrent
// requests. A closed client (hasBeenClosed) is replaced — a closed
// MongoClient can never reconnect — and a failed connect clears the cache
// so the next request retries instead of reusing a rejected promise.
// The shared client is never closed by application code.
if (!process.env.MONGODB_URI) {
  throw new Error("MONGODB_URI environment variable is not set");
}
let client = new MongoClient(process.env.MONGODB_URI);
let dbPromise = null;

export async function getDb() {
  if (client.s?.hasBeenClosed) {
    client = new MongoClient(process.env.MONGODB_URI);
    dbPromise = null;
  }
  if (!dbPromise) {
    dbPromise = client.connect().then(async (c) => {
      const db = c.db(DB_NAME);
      await Promise.all([
        db.collection("categories").createIndex({ name: 1 }, { unique: true }).catch(() => {}),
        db.collection("listings").createIndex({ sellerId: 1, createdAt: -1 }),
        db.collection("listings").createIndex({ categoryId: 1, status: 1 }),
        db.collection("listings").createIndex({ status: 1, isFeatured: -1, createdAt: -1 }),
        db.collection("listings").createIndex({ status: 1, price: 1 }),
        db.collection("listings").createIndex({ status: 1, views: -1 }),
        db.collection("listings").createIndex({ title: "text", description: "text", location: 1 }),
        db.collection("orders").createIndex({ buyerId: 1, createdAt: -1 }),
        db.collection("orders").createIndex({ sellerId: 1, status: 1, createdAt: -1 }),
        db.collection("orders").createIndex({ listingId: 1, status: 1 }),
        // At most one unpaid pending reservation per listing (race guard).
        db.collection("orders").createIndex(
          { listingId: 1 },
          { unique: true, partialFilterExpression: { status: "pending", paymentStatus: "unpaid" } }
        ),
        db.collection("payments").createIndex({ orderId: 1 }),
        db.collection("payments").createIndex({ transactionId: 1 }, { unique: true }),
        db.collection("reviews").createIndex({ orderId: 1 }, { unique: true }),
        db.collection("reviews").createIndex({ sellerId: 1, createdAt: -1 }),
        db.collection("reviews").createIndex({ reviewerId: 1 }),
        db.collection("sellerApplications").createIndex({ userId: 1, status: 1 }),
        db.collection("sellerApplications").createIndex({ status: 1, createdAt: -1 }),
      ]).catch((e) => console.error("index creation:", e.message));
      return db;
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function connectToMongoDB() {
  await getDb();
  console.log(`Connected to MongoDB (${DB_NAME})`);
  return client;
}
