import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";
import { createRedemptionHandlers } from "./http";

export const redemptionHandlers = createRedemptionHandlers(
  database.db,
  auth,
);
