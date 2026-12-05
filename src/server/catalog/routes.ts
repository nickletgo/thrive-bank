import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";
import { createCatalogHandlers } from "./http";

export const catalogHandlers = createCatalogHandlers(database.db, auth);
