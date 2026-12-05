import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { PoolClient } from "pg";

import { createDatabase } from "@/server/db";

export async function startTestDatabase() {
  const container = await new PostgreSqlContainer(
    "postgres:17-alpine",
  ).start();
  const database = createDatabase(container.getConnectionUri());
  const openClients = new Set<PoolClient>();
  database.db.$client.on("connect", (client) => {
    openClients.add(client);
    client.once("end", () => openClients.delete(client));
  });

  await migrate(database.db, { migrationsFolder: "./drizzle" });

  return {
    db: database.db,
    connectionString: container.getConnectionUri(),
    stop: async () => {
      await database.close();
      // pg-pool can finish draining before its clients finish disconnecting.
      await Promise.all([...openClients].map((client) =>
        new Promise<void>((resolve) => { client.once("end", resolve); })));
      await container.stop();
    },
  };
}
