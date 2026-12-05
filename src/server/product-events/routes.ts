import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";

import { createProductEventHandlers } from "./http";

export const productEventHandlers = createProductEventHandlers(database.db, auth);
