"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function SignOutButton() {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);

  async function handleSignOut() {
    setSubmitting(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.push("/login");
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleSignOut}
      disabled={submitting}
      className="text-label-large"
      style={{
        padding: "10px 16px",
        borderRadius: "10px",
        border: "1px solid var(--color-outline-variant)",
        backgroundColor: "var(--color-surface-container-lowest)",
        color: "var(--color-on-surface)",
        cursor: submitting ? "wait" : "pointer",
      }}
    >
      {submitting ? "Signing out..." : "Sign out"}
    </button>
  );
}
