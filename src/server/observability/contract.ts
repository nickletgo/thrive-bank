import { z } from "zod";

export const browserDiagnosticBody = z.object({
  type: z.enum(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError"]),
}).strict();

export const browserDiagnosticResponseSchema = z.object({
  data: z.object({ received: z.literal(true) }).strict(),
}).strict();

export type BrowserDiagnosticResponse = z.infer<typeof browserDiagnosticResponseSchema>;
