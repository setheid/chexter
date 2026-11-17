import { MongoClient, type Db } from "mongodb";

let client: MongoClient | null = null;
let db: Db | null = null;

export async function connectMongo(uri: string, dbName: string): Promise<Db> {
  if (db) {
    return db;
  }

  client = new MongoClient(uri);
  await client.connect();
  db = client.db(dbName);
  return db;
}

export function getDb(): Db {
  if (!db) {
    throw new Error("MongoDB connection has not been initialized");
  }

  return db;
}

export async function closeMongo(): Promise<void> {
  if (client) {
    await client.close();
  }

  client = null;
  db = null;
}
