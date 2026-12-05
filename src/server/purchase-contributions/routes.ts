import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";
import { createPurchaseContributionHandlers } from "./http";

export const purchaseContributionHandlers =
  createPurchaseContributionHandlers(database.db, auth);
