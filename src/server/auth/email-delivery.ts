import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import type { CreateEmailOptions } from "resend";

export type SignInCodeMessage = {
  email: string;
  code: string;
  expiresInMinutes: number;
};

export interface EmailCodeDelivery {
  sendSignInCode(message: SignInCodeMessage): Promise<void>;
}

export class EmailDeliveryError extends Error {
  constructor() {
    super("Sign-in code delivery failed.");
    this.name = "EmailDeliveryError";
  }
}

export class ResendEmailCodeDelivery implements EmailCodeDelivery {
  constructor(
    private readonly apiKey: string | undefined,
    private readonly from: string | undefined,
  ) {}

  async sendSignInCode(message: SignInCodeMessage) {
    if (!this.apiKey || !this.from) {
      throw new Error(
        "RESEND_API_KEY and AUTH_EMAIL_FROM are required for email delivery.",
      );
    }

    const body = {
      from: this.from,
      to: message.email,
      subject: "Your Thrive Bank sign-in code",
      text: `Your sign-in code is ${message.code}. It expires in ${message.expiresInMinutes} minutes.`,
    } satisfies CreateEmailOptions;

    try {
      // The SDK logs provider error bodies outside production; those can contain PII.
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new EmailDeliveryError();
      }
      const result: unknown = await response.json();
      if (!result || typeof result !== "object" || !("id" in result) || typeof result.id !== "string") {
        throw new EmailDeliveryError();
      }
    } catch (error) {
      if (error instanceof TypeError || error instanceof DOMException || error instanceof SyntaxError) {
        throw new EmailDeliveryError();
      }
      throw error;
    }
  }
}

export class FileEmailCodeDelivery implements EmailCodeDelivery {
  constructor(private readonly outboxPath: string) {}

  async sendSignInCode(message: SignInCodeMessage) {
    await mkdir(dirname(this.outboxPath), { recursive: true });
    await appendFile(this.outboxPath, `${JSON.stringify(message)}\n`, "utf8");
  }
}

export function isLocalCodeAutofillEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env.NODE_ENV === "development" &&
    env.VERCEL !== "1" &&
    env.THRIVE_E2E === "1" &&
    env.EMAIL_DELIVERY === "file" &&
    Boolean(env.TEST_EMAIL_OUTBOX_PATH)
  );
}

export function createEmailCodeDelivery(
  env: NodeJS.ProcessEnv = process.env,
): EmailCodeDelivery {
  if (env.EMAIL_DELIVERY === "file") {
    if (env.NODE_ENV === "production") {
      throw new Error("File email delivery cannot run in production.");
    }
    if (!env.TEST_EMAIL_OUTBOX_PATH) {
      throw new Error("TEST_EMAIL_OUTBOX_PATH is required for file delivery.");
    }
    return new FileEmailCodeDelivery(env.TEST_EMAIL_OUTBOX_PATH);
  }

  return new ResendEmailCodeDelivery(
    env.RESEND_API_KEY,
    env.AUTH_EMAIL_FROM,
  );
}
