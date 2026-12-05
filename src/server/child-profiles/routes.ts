import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";
import { createChildProfileHandlers } from "./http";

export const childProfileHandlers = createChildProfileHandlers(
  database.db,
  auth,
);
