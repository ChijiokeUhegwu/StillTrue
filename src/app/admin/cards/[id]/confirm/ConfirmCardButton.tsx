"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface ConfirmCardButtonProps {
  cardId: string;
  contentHash: string;
}

export function ConfirmCardButton({
  cardId,
  contentHash,
}: ConfirmCardButtonProps) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirm() {
    setSubmitting(true);
    setMessage(null);
    setError(null);
    try {
      const response = await fetch(
        `/api/admin/cards/${encodeURIComponent(cardId)}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contentHash }),
        },
      );
      const data = (await response.json()) as {
        error?: string;
        lastConfirmedAt?: string;
        nextReviewOn?: string;
      };
      if (!response.ok) {
        setError(data.error ?? `Confirmation failed (${response.status}).`);
        return;
      }
      setMessage(
        `Confirmed on ${data.lastConfirmedAt}. Next review due: ${data.nextReviewOn}.`,
      );
      router.refresh();
    } catch {
      setError("Network error while confirming card.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <button
        type="button"
        onClick={handleConfirm}
        disabled={submitting}
        className="text-label-large"
        style={{
          alignSelf: "flex-start",
          padding: "10px 20px",
          borderRadius: "10px",
          border: "none",
          cursor: submitting ? "wait" : "pointer",
          backgroundColor: "var(--color-primary)",
          color: "var(--color-on-primary)",
        }}
      >
        {submitting ? "Confirming..." : "Confirm card is still accurate"}
      </button>
      {message ? (
        <p
          className="text-body-medium"
          style={{
            margin: 0,
            padding: "10px 14px",
            borderRadius: "8px",
            backgroundColor: "var(--color-primary-container)",
            color: "var(--color-on-primary-container)",
          }}
        >
          {message}
        </p>
      ) : null}
      {error ? (
        <p
          className="text-body-medium"
          style={{
            margin: 0,
            padding: "10px 14px",
            borderRadius: "8px",
            backgroundColor: "var(--color-error-container)",
            color: "var(--color-on-error-container)",
          }}
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
