import { auth } from "./auth";
import { createAuthHandlers } from "./http";

export const authHandlers = createAuthHandlers(auth);
