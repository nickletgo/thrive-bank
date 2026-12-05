import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";
import { createBankDayHandlers } from "./http";

export const bankDayHandlers = createBankDayHandlers(database.db, auth);
