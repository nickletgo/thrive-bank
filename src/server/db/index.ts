import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "./schema";

export function createDatabase(connectionString: string) {
  const pool = new Pool({ connectionString });

  return {
    db: drizzle(pool, { schema }),
    close: () => pool.end(),
  };
}

const connectionString =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@127.0.0.1:5432/thrive_bank";

export const database = createDatabase(connectionString);
