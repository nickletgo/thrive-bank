import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { emailOTP } from "better-auth/plugins";

import type { EmailCodeDelivery } from "./email-delivery";
import { createEmailCodeDelivery } from "./email-delivery";
import { pilotInvitedEmails } from "./pilot-access";
import { database } from "@/server/db";
import * as schema from "@/server/db/schema";

type Database = typeof database.db;

type AuthOptions = {
  db: Database;
  delivery: EmailCodeDelivery;
  baseURL: string;
  secret: string;
  codeExpiresInSeconds?: number;
  invitedEmails?: readonly string[];
};

export function createAuth({
  db,
  delivery,
  baseURL,
  secret,
  codeExpiresInSeconds = 300,
  invitedEmails = pilotInvitedEmails(),
}: AuthOptions) {
  const isInvited = (email: string) => invitedEmails === undefined ||
    invitedEmails.some((invited) => invited.trim().toLowerCase() === email.trim().toLowerCase());
  const instance = betterAuth({
    appName: "Thrive Bank",
    baseURL,
    trustedOrigins: trustedOrigins(baseURL),
    secret,
    logger: { disabled: true },
    database: drizzleAdapter(db, {
      provider: "pg",
      schema,
    }),
    emailAndPassword: {
      enabled: false,
    },
    plugins: [
      {
        id: "required-email-delivery",
        init() {
          return {
            context: {
              // Better Auth otherwise logs and suppresses delivery failures.
              async runInBackgroundOrAwait(task: Promise<unknown> | void) {
                return await task;
              },
            },
          };
        },
      },
      emailOTP({
        expiresIn: codeExpiresInSeconds,
        allowedAttempts: 3,
        storeOTP: "hashed",
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "sign-in") {
            return;
          }
          await delivery.sendSignInCode({
            email,
            code: otp,
            expiresInMinutes: Math.max(
              1,
              Math.ceil(codeExpiresInSeconds / 60),
            ),
          });
        },
      }),
    ],
  });
  return {
    ...instance,
    isInvited,
    api: {
      ...instance.api,
      async getSession(input: { headers: Headers }) {
        const session = await instance.api.getSession(input);
        return session && isInvited(session.user.email) ? session : null;
      },
    },
  };
}

function trustedOrigins(baseURL: string) {
  const origin = new URL(baseURL).origin;
  if (process.env.NODE_ENV === "production") {
    return [origin];
  }
  const url = new URL(origin);
  const localAlternative =
    url.hostname === "localhost"
      ? origin.replace("localhost", "127.0.0.1")
      : url.hostname === "127.0.0.1"
        ? origin.replace("127.0.0.1", "localhost")
        : undefined;
  return localAlternative ? [origin, localAlternative] : [origin];
}

function authenticationSecret() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (process.env.NODE_ENV === "production" && (!secret || secret.length < 32)) {
    throw new Error("A BETTER_AUTH_SECRET of at least 32 characters is required in production.");
  }
  return secret ?? "development-only-secret-change-before-deploy";
}

export const auth = createAuth({
  db: database.db,
  delivery: createEmailCodeDelivery(),
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
  secret: authenticationSecret(),
});
