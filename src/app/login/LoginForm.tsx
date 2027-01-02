"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      const data = (await response.json()) as {
        error?: string;
        user?: { role: "MEMBER" | "VIEWER" | "ADMIN" };
      };

      if (!response.ok) {
        setError(data.error ?? "Incorrect email or password");
        return;
      }

      if (data.user?.role === "ADMIN" || data.user?.role === "VIEWER") {
        router.push("/dashboard");
      } else {
        router.push("/");
      }
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      style={{ display: "flex", flexDirection: "column", gap: "16px" }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
        <label
          htmlFor="email"
          className="text-label-large"
          style={{ color: "var(--color-on-surface)" }}
        >
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="text-body-medium"
          style={{
            padding: "10px 12px",
            borderRadius: "10px",
            border: "1px solid var(--color-outline)",
            backgroundColor: "var(--color-surface)",
            color: "var(--color-on-surface)",
          }}
        />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
        <label
          htmlFor="password"
          className="text-label-large"
          style={{ color: "var(--color-on-surface)" }}
        >
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="text-body-medium"
          style={{
            padding: "10px 12px",
            borderRadius: "10px",
            border: "1px solid var(--color-outline)",
            backgroundColor: "var(--color-surface)",
            color: "var(--color-on-surface)",
          }}
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="text-body-medium"
          style={{
            margin: 0,
            padding: "10px 12px",
            borderRadius: "8px",
            backgroundColor: "var(--color-error-container)",
            color: "var(--color-on-error-container)",
          }}
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={submitting}
        className="text-label-large"
        style={{
          padding: "11px 20px",
          borderRadius: "10px",
          border: "none",
          cursor: submitting ? "wait" : "pointer",
          backgroundColor: "var(--color-primary)",
          color: "var(--color-on-primary)",
        }}
      >
        {submitting ? "Signing in..." : "Sign in"}
      </button>
    </form>
  );
}
