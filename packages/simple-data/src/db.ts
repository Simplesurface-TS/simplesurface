import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

export function createDb(connectionString = process.env.DATABASE_URL) {
  const pool = new pg.Pool({
    connectionString: connectionString ?? "postgresql://postgres@localhost:5432/databank",
  });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export type Db = ReturnType<typeof createDb>["db"];
