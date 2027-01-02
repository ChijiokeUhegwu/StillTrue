import { Role } from "@prisma/client";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { SESSION_COOKIE_NAME, getSessionByToken } from "@/lib/auth/session";
import { addDaysIso, computeReviewState } from "@/lib/cards/review-state";
import { ConfirmCardButton } from "./ConfirmCardButton";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ConfirmCardPage(props: {
  params: Promise<{ id: string }>;
}) {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null;
  const session = token ? await getSessionByToken(token) : null;

  // FR-15: ADMIN only — checked server-side in page handler.
  if (!session || session.user.role !== Role.ADMIN) {
    return (
      <main
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
        }}
      >
        <section
          style={{
            maxWidth: "460px",
            width: "100%",
            padding: "28px",
            borderRadius: "16px",
            backgroundColor: "var(--color-surface-container-lowest)",
            border: "1px solid var(--color-outline-variant)",
          }}
        >
          <h1 className="text-headline-small" style={{ margin: "0 0 8px 0" }}>
            {!session ? "Sign in required" : "Forbidden"}
          </h1>
          <p
            className="text-body-medium"
            style={{ margin: 0, color: "var(--color-on-surface-variant)" }}
          >
            Card confirmation is restricted to ADMIN users.
          </p>
          {!session ? (
            <div style={{ marginTop: "16px" }}>
              <Link
                href="/login"
                className="text-label-large"
                style={{
                  display: "inline-block",
                  padding: "10px 18px",
                  borderRadius: "10px",
                  backgroundColor: "var(--color-primary)",
                  color: "var(--color-on-primary)",
                  textDecoration: "none",
                }}
              >
                Go to Sign in
              </Link>
            </div>
          ) : null}
        </section>
      </main>
    );
  }

  const { id } = await props.params;
  const card = await db.card.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      category: true,
      status: true,
      owner: true,
      source: true,
      content: true,
      sampleQuestions: true,
      contentHash: true,
      reviewIntervalDays: true,
      graceDays: true,
      lastConfirmedAt: true,
      lastIngestedAt: true,
    },
  });

  if (!card) {
    notFound();
  }

  const review = computeReviewState({
    lastConfirmedAt: card.lastConfirmedAt,
    reviewIntervalDays: card.reviewIntervalDays,
    graceDays: card.graceDays,
  });
  const quarantineStartsOn = addDaysIso(review.quarantineOn, 1);

  return (
    <main style={{ maxWidth: "760px", margin: "0 auto", padding: "32px 24px" }}>
      <p
        className="text-label-medium"
        style={{
          color: "var(--color-primary)",
          margin: "0 0 6px 0",
          letterSpacing: "0.04em",
          textTransform: "uppercase",
        }}
      >
        {card.id} · {review.state}
      </p>
      <h1 className="text-headline-medium" style={{ margin: "0 0 16px 0" }}>
        {card.title}
      </h1>

      <section
        style={{
          padding: "24px",
          borderRadius: "16px",
          backgroundColor: "var(--color-surface-container-lowest)",
          border: "1px solid var(--color-outline-variant)",
          boxShadow: "var(--shadow-soft)",
          marginBottom: "24px",
        }}
      >
        <p
          className="text-label-medium"
          style={{ margin: "0 0 8px 0", color: "var(--color-on-surface-variant)" }}
        >
          Full card text (review carefully before confirming)
        </p>
        <p
          className="text-body-large"
          style={{
            margin: "0 0 20px 0",
            whiteSpace: "pre-wrap",
            color: "var(--color-on-surface)",
          }}
        >
          {card.content}
        </p>

        <p
          className="text-label-medium"
          style={{ margin: "0 0 8px 0", color: "var(--color-on-surface-variant)" }}
        >
          Sample questions
        </p>
        <ul
          className="text-body-medium"
          style={{ margin: "0 0 20px 0", paddingLeft: "20px" }}
        >
          {card.sampleQuestions.map((question) => (
            <li key={question}>{question}</li>
          ))}
        </ul>

        <dl
          className="text-body-small"
          style={{
            display: "grid",
            gridTemplateColumns: "auto 1fr",
            gap: "6px 16px",
            margin: "0 0 20px 0",
            color: "var(--color-on-surface-variant)",
          }}
        >
          <dt>Owner</dt>
          <dd style={{ margin: 0 }}>{card.owner}</dd>
          <dt>Source</dt>
          <dd style={{ margin: 0 }}>{card.source}</dd>
          <dt>Category / Status</dt>
          <dd style={{ margin: 0 }}>
            {card.category} / {card.status}
          </dd>
          <dt>Last confirmed</dt>
          <dd style={{ margin: 0 }}>{review.lastConfirmedAt}</dd>
          <dt>Next review due</dt>
          <dd style={{ margin: 0 }}>{review.nextReviewOn}</dd>
          <dt>Quarantine date</dt>
          <dd style={{ margin: 0 }}>{quarantineStartsOn}</dd>
          <dt>Content hash</dt>
          <dd style={{ margin: 0, wordBreak: "break-all" }}>
            <code>{card.contentHash}</code>
          </dd>
        </dl>

        <ConfirmCardButton cardId={card.id} contentHash={card.contentHash} />
      </section>
    </main>
  );
}
