import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";
import { createHouseholdHandlers } from "./http";

export const householdHandlers = createHouseholdHandlers(database.db, auth);
