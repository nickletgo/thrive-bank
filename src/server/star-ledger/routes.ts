import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";
import { createStarLedgerHandlers } from "./http";

export const starLedgerHandlers = createStarLedgerHandlers(database.db, auth);
