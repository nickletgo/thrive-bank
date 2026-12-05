import { auth } from "@/server/auth/auth";
import { database } from "@/server/db";
import { createStarAwardPresetHandlers } from "./http";

export const starAwardPresetHandlers = createStarAwardPresetHandlers(database.db, auth);
