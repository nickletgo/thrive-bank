"use client";

import { FormEvent, useState } from "react";
import type { z } from "zod";
import type { errorResponseSchema } from "@/contracts/shared";
import type { RequestCodeInput, SignInInput } from "@/server/auth/contract";
import { restoreDeviceSessionCookie } from "./home/device-session";
import { useClientReady } from "./use-client-ready";

type ErrorResponse = z.infer<typeof errorResponseSchema>;

export function SignInForm({
  localCodeAutofill = false,
}: {
  localCodeAutofill?: boolean;
}) {
  const ready = useClientReady();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeRequested, setCodeRequested] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function sendAuthRequest(
    path: "code" | "session",
    body: RequestCodeInput | SignInInput,
  ) {
    try {
      return await fetch(`/api/v1/auth/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (failure) {
      setSubmitting(false);
      if (!(failure instanceof TypeError)) throw failure;
      setError("Could not connect. Check your connection and try again.");
      return null;
    }
  }

  async function requestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");

    const response = await sendAuthRequest("code", { email });
    if (!response) return;

    if (!response.ok) {
      const result = (await response.json()) as ErrorResponse;
      setError(result.error?.message ?? "The code could not be sent.");
      setSubmitting(false);
      return;
    }

    setCode("");
    if (localCodeAutofill) {
      try {
        const localResponse = await fetch(
          `/api/test/email-code?email=${encodeURIComponent(email.toLowerCase())}`,
          { cache: "no-store" },
        );
        if (!localResponse.ok) throw new Error("Local code unavailable.");
        const result: unknown = await localResponse.json();
        if (
          !result ||
          typeof result !== "object" ||
          !("code" in result) ||
          typeof result.code !== "string" ||
          !/^\d{6}$/.test(result.code)
        ) {
          throw new Error("Local code unavailable.");
        }
        setCode(result.code);
      } catch {
        setError(
          "Could not fill the local test code. Enter it manually or use a different email to try again.",
        );
      }
    }
    setCodeRequested(true);
    setSubmitting(false);
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");

    const response = await sendAuthRequest("session", { email, code });
    if (!response) return;

    if (!response.ok) {
      const result = (await response.json()) as ErrorResponse;
      setError(result.error?.message ?? "Sign in could not be completed.");
      setSubmitting(false);
      return;
    }

    restoreDeviceSessionCookie();
    window.location.replace("/home");
  }

  if (codeRequested) {
    return (
      <form className="auth-form" onSubmit={signIn}>
        <div className="form-heading">
          <p className="eyebrow">
            {localCodeAutofill ? "Local test" : "Check your email"}
          </p>
          <h2>Enter your code</h2>
          <p>Enter the code sent to {email}</p>
        </div>
        <label htmlFor="code">Six-digit code</label>
        <input
          aria-describedby={error ? "sign-in-error" : undefined}
          autoFocus
          autoComplete="one-time-code"
          id="code"
          inputMode="numeric"
          maxLength={6}
          onChange={(event) => setCode(event.target.value)}
          pattern="[0-9]{6}"
          required
          value={code}
        />
        {localCodeAutofill && !error ? (
          <p role="status">
            Your local test code is filled in. No email was sent.
          </p>
        ) : null}
        {error ? (
          <p className="form-error" id="sign-in-error" role="alert">
            {error}
          </p>
        ) : null}
        <button className="primary-button" disabled={submitting} type="submit">
          {submitting ? "Entering..." : "Enter Thrive Bank"}
        </button>
        <button
          className="text-button"
          onClick={() => {
            setCodeRequested(false);
            setCode("");
            setError("");
          }}
          type="button"
        >
          Use a different email
        </button>
      </form>
    );
  }

  return (
    <form className="auth-form" onSubmit={requestCode}>
      <div className="form-heading">
        <p className="eyebrow">Guardian access</p>
        <h2>Sign in without a password</h2>
        <p>
          {localCodeAutofill
            ? "Local test: no email is sent. Your one-time code will be filled in automatically."
            : "We'll email a one-time code that expires in five minutes."}
        </p>
      </div>
      <label htmlFor="email">Guardian email</label>
      <input
        aria-describedby={error ? "sign-in-error" : undefined}
        autoComplete="email"
        disabled={!ready}
        id="email"
        onChange={(event) => setEmail(event.target.value)}
        required
        type="email"
        value={email}
      />
      {error ? (
        <p className="form-error" id="sign-in-error" role="alert">
          {error}
        </p>
      ) : null}
      <button
        className="primary-button"
        disabled={!ready || submitting}
        type="submit"
      >
        {submitting ? "Sending..." : "Email me a sign-in code"}
      </button>
    </form>
  );
}
