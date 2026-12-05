import { z } from "zod";

export const requestCodeBody = z.object({ email: z.email() });
export const signInBody = z.object({
  email: z.email(),
  code: z.string().regex(/^\d{6}$/),
});
export const requestCodeResponseSchema = z.object({
  data: z.object({ status: z.literal("code_sent") }),
});
export const guardianResponseSchema = z.object({
  data: z.object({ guardian: z.object({ id: z.string() }) }),
});

export type RequestCodeInput = z.infer<typeof requestCodeBody>;
export type SignInInput = z.infer<typeof signInBody>;
export type GuardianResponse = z.infer<typeof guardianResponseSchema>;
