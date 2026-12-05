import { redirect } from "next/navigation";
import { headers } from "next/headers";

import { SignInForm } from "./sign-in-form";
import { auth } from "@/server/auth/auth";
import { isLocalCodeAutofillEnabled } from "@/server/auth/email-delivery";

export default function Home() {
  return <SignInPage />;
}

async function SignInPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session) {
    redirect("/home");
  }

  return (
    <main className="app-stage">
      <section className="phone-frame auth-screen">
        <header className="brand-header">
          <StarSeal />
          <span>Thrive Bank</span>
        </header>
        <div className="auth-intro">
          <p className="eyebrow">A Guardian-only Star Ledger</p>
          <h1>Your family promises, kept visible.</h1>
          <p>
            Record symbolic Stars with calm, consistent rules. Children take
            part in the conversation while a Guardian operates every screen.
          </p>
        </div>
        <SignInForm localCodeAutofill={isLocalCodeAutofillEnabled()} />
        <footer className="auth-note">
          <strong>Not a real bank.</strong> Thrive Bank does not hold money or
          create child accounts.
        </footer>
      </section>
    </main>
  );
}

function StarSeal() {
  return (
    <svg aria-hidden="true" className="star-seal" viewBox="0 0 40 40">
      <path d="M20 3 24 16 37 20 24 24 20 37 16 24 3 20 16 16Z" />
    </svg>
  );
}
