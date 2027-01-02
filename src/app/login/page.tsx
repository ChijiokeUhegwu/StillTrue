import { Role } from "@prisma/client";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE_NAME, getSessionByToken } from "@/lib/auth/session";
import { LoginForm } from "./LoginForm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null;
  const session = token ? await getSessionByToken(token) : null;

  if (
    session &&
    (session.user.role === Role.ADMIN || session.user.role === Role.VIEWER)
  ) {
    redirect("/dashboard");
  }

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        backgroundColor: "var(--color-background)",
        color: "var(--color-on-background)",
      }}
    >
      <section
        style={{
          maxWidth: "420px",
          width: "100%",
          padding: "32px",
          borderRadius: "16px",
          backgroundColor: "var(--color-surface-container-lowest)",
          border: "1px solid var(--color-outline-variant)",
          boxShadow: "var(--shadow-soft)",
        }}
      >
        <p
          className="text-label-medium"
          style={{
            margin: "0 0 6px 0",
            color: "var(--color-primary)",
            letterSpacing: "0.04em",
            textTransform: "uppercase",
          }}
        >
          StillTrue
        </p>
        <h1
          className="text-headline-small"
          style={{ margin: "0 0 8px 0", color: "var(--color-on-surface)" }}
        >
          Sign in
        </h1>
        <p
          className="text-body-medium"
          style={{
            margin: "0 0 24px 0",
            color: "var(--color-on-surface-variant)",
          }}
        >
          Enter your email and password to access your account.
        </p>

        <LoginForm />

        <p
          className="text-body-small"
          style={{
            margin: "20px 0 0 0",
            color: "var(--color-on-surface-variant)",
          }}
        >
          <Link href="/" style={{ color: "var(--color-primary)" }}>
            Back to home
          </Link>
        </p>
      </section>
    </main>
  );
}
