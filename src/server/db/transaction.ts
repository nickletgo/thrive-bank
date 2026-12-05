import type { database } from "@/server/db";

export type Database = typeof database.db;
export type DatabaseTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];

export function runInTransaction<T>(
  db: Database,
  transaction: DatabaseTransaction | undefined,
  operation: (tx: DatabaseTransaction) => Promise<T>,
) {
  return transaction ? operation(transaction) : db.transaction(operation);
}
