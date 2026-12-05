import { z } from "zod";

export const invitationRequired = {
  code: "PILOT_INVITATION_REQUIRED",
  message: "This review build is invite-only. Use your invited Guardian email.",
} as const;

export function pilotInvitedEmails(env: NodeJS.ProcessEnv = process.env) {
  const configured = env.PILOT_INVITED_EMAILS;
  if (configured === undefined) {
    return env.NODE_ENV === "production" || env.VERCEL === "1" ? [] : undefined;
  }
  const emails = configured.split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  if (emails.some((email) => !z.email().safeParse(email).success)) {
    throw new Error("PILOT_INVITED_EMAILS must contain comma-separated email addresses.");
  }
  return emails;
}
