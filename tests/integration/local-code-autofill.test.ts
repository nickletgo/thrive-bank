import { describe, expect, it } from "vitest";

import { isLocalCodeAutofillEnabled } from "@/server/auth/email-delivery";

const localEnvironment = {
  NODE_ENV: "development",
  VERCEL: "0",
  THRIVE_E2E: "1",
  EMAIL_DELIVERY: "file",
  TEST_EMAIL_OUTBOX_PATH: "/tmp/thrive-test-outbox.jsonl",
} satisfies NodeJS.ProcessEnv;

describe("local sign-in code autofill boundary", () => {
  it("enables autofill for the isolated development server", () => {
    expect(isLocalCodeAutofillEnabled(localEnvironment)).toBe(true);
  });

  it.each([
    { NODE_ENV: "production" as const },
    { VERCEL: "1" },
    { THRIVE_E2E: undefined },
    { EMAIL_DELIVERY: "resend" },
    { TEST_EMAIL_OUTBOX_PATH: undefined },
  ])("disables autofill when the local boundary is missing: %j", (override) => {
    expect(
      isLocalCodeAutofillEnabled({ ...localEnvironment, ...override }),
    ).toBe(false);
  });
});
