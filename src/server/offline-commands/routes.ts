import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";
import { createOfflineCommandHandlers } from "./http";

export const offlineCommandHandlers = createOfflineCommandHandlers(
  database.db,
  auth,
);

