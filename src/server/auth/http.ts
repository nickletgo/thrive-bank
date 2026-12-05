import type { createAuth } from "./auth";
import { requestCodeBody, signInBody, type GuardianResponse } from "./contract";
import { invitationRequired } from "./pilot-access";
import { EmailDeliveryError } from "./email-delivery";

type Auth = ReturnType<typeof createAuth>;

function json(data: unknown, init: ResponseInit) {
  return Response.json(data, init);
}

export function createAuthHandlers(auth: Auth) {
  return {
    async requestCode(request: Request) {
      const body = requestCodeBody.safeParse(await request.json());

      if (!body.success) {
        return json(
          {
            error: {
              code: "EMAIL_INVALID",
              message: "Enter a valid email address.",
            },
          },
          { status: 400 },
        );
      }

      if (!auth.isInvited(body.data.email)) {
        return json({ error: invitationRequired }, { status: 403 });
      }

      try {
        await auth.api.sendVerificationOTP({
          body: {
            email: body.data.email,
            type: "sign-in",
          },
        });
      } catch (error) {
        if (!(error instanceof EmailDeliveryError)) throw error;
        console.error("Sign-in code delivery failed.");
        return json({
          error: {
            code: "EMAIL_DELIVERY_FAILED",
            message: "Your sign-in code could not be sent. Try again shortly.",
          },
        }, { status: 503 });
      }

      return json({ data: { status: "code_sent" } }, { status: 202 });
    },

    async signIn(request: Request) {
      const body = signInBody.safeParse(await request.json());

      if (!body.success) {
        return json(
          {
            error: {
              code: "AUTH_CODE_INVALID",
              message: "Enter the six-digit code from your email.",
            },
          },
          { status: 400 },
        );
      }

      if (!auth.isInvited(body.data.email)) {
        return json({ error: invitationRequired }, { status: 403 });
      }

      const authResponse = await auth.handler(
        new Request(
          new URL("/api/auth/sign-in/email-otp", request.url),
          {
            method: "POST",
            headers: request.headers,
            body: JSON.stringify({
              email: body.data.email,
              otp: body.data.code,
            }),
          },
        ),
      );

      if (!authResponse.ok) {
        const failure = (await authResponse.json()) as {
          code?: string;
        };
        const expired = failure.code === "OTP_EXPIRED";

        return json(
          {
            error: {
              code: expired ? "AUTH_CODE_EXPIRED" : "AUTH_CODE_INVALID",
              message: expired
                ? "That sign-in code has expired. Request a new code."
                : "That sign-in code is invalid.",
            },
          },
          { status: 400 },
        );
      }

      const result = (await authResponse.json()) as {
        user: { id: string };
      };
      const headers = new Headers();
      const sessionCookie = authResponse.headers.get("set-cookie");
      if (sessionCookie) {
        headers.set("set-cookie", sessionCookie);
      }

      return json(
        { data: { guardian: { id: result.user.id } } } satisfies GuardianResponse,
        { status: 200, headers },
      );
    },

    async guardian(request: Request) {
      const session = await auth.api.getSession({
        headers: request.headers,
      });

      if (!session) {
        return json(
          {
            error: {
              code: "AUTH_REQUIRED",
              message: "Sign in to continue.",
            },
          },
          { status: 401 },
        );
      }

      return json(
        { data: { guardian: { id: session.user.id } } } satisfies GuardianResponse,
        { status: 200 },
      );
    },

    async signOut(request: Request) {
      const authResponse = await auth.handler(
        new Request(new URL("/api/auth/sign-out", request.url), {
          method: "POST",
          headers: request.headers,
        }),
      );

      if (!authResponse.ok) {
        return json(
          {
            error: {
              code: "SIGN_OUT_FAILED",
              message: "Sign out could not be completed.",
            },
          },
          { status: authResponse.status },
        );
      }

      const headers = new Headers();
      const clearedCookie = authResponse.headers.get("set-cookie");
      if (clearedCookie) {
        headers.set("set-cookie", clearedCookie);
      }

      return new Response(null, { status: 204, headers });
    },
  };
}
