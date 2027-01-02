import { Role } from "@prisma/client";
import Link from "next/link";
import { cookies } from "next/headers";
import { SESSION_COOKIE_NAME, getSessionByToken } from "@/lib/auth/session";
import { type ReviewState } from "@/lib/cards/review-state";
import { getDashboardData } from "@/lib/dashboard/data";
import { SignOutButton } from "./SignOutButton";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function stateBadgeColors(state: ReviewState): {
  bg: string;
  fg: string;
} {
  if (state === "QUARANTINED") {
    return {
      bg: "var(--color-error-container)",
      fg: "var(--color-on-error-container)",
    };
  }
  if (state === "DUE") {
    return {
      bg: "var(--color-warning-container)",
      fg: "var(--color-on-warning-container)",
    };
  }
  return {
    bg: "var(--color-primary-container)",
    fg: "var(--color-on-primary-container)",
  };
}

export default async function DashboardPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null;
  const session = token ? await getSessionByToken(token) : null;

  // FR-19: VIEWER and ADMIN only (checked server-side in page handler).
  if (
    !session ||
    (session.user.role !== Role.VIEWER && session.user.role !== Role.ADMIN)
  ) {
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
            The dashboard is restricted to VIEWER and ADMIN accounts.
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

  const isAdmin = session.user.role === Role.ADMIN;
  const data = await getDashboardData();

  return (
    <main style={{ maxWidth: "1200px", margin: "0 auto", padding: "32px 24px" }}>
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: "16px",
          marginBottom: "24px",
        }}
      >
        <div>
          <p
            className="text-label-medium"
            style={{
              margin: "0 0 4px 0",
              color: "var(--color-primary)",
              letterSpacing: "0.04em",
              textTransform: "uppercase",
            }}
          >
            StillTrue · {session.user.role}
          </p>
          <h1 className="text-headline-medium" style={{ margin: "0 0 6px 0" }}>
            Knowledge Health & Costs
          </h1>
          <p
            className="text-body-small"
            style={{ margin: 0, color: "var(--color-on-surface-variant)" }}
          >
            States computed live for Africa/Lagos date {data.todayIso}. Demo runs
            use Gemini free tier (₦0 actual spend).
          </p>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
          {isAdmin ? (
            <Link
              href="/admin/logs"
              className="text-label-large"
              style={{
                padding: "10px 16px",
                borderRadius: "10px",
                border: "1px solid var(--color-outline-variant)",
                backgroundColor: "var(--color-surface-container-lowest)",
                color: "var(--color-primary)",
                textDecoration: "none",
              }}
            >
              View Question Logs (ADMIN)
            </Link>
          ) : null}
          <SignOutButton />
        </div>
      </header>

      {data.counts.unsentNotices > 0 ? (
        <section
          role="alert"
          style={{
            marginBottom: "20px",
            padding: "12px 16px",
            borderRadius: "12px",
            backgroundColor: "var(--color-warning-container)",
            color: "var(--color-on-warning-container)",
          }}
          className="text-body-medium"
        >
          {data.counts.unsentNotices} review notice email(s) are pending retry.
        </section>
      ) : null}

      <section
        aria-label="Summary metrics"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: "12px",
          marginBottom: "28px",
        }}
      >
        {[
          { label: "Quarantined", value: String(data.counts.quarantined), note: "Stopped answering" },
          { label: "Due", value: String(data.counts.due), note: "In grace period" },
          { label: "Current", value: String(data.counts.current), note: `Of ${data.counts.total} cards` },
          {
            label: "Embedding Calls",
            value: String(data.cost.totalEmbeddingCalls),
            note: `Last run: ${data.cost.lastRunCalls}`,
          },
          {
            label: `Last Run Cost (${data.cost.costLabel})`,
            value: `$${data.cost.lastRunCostUsd}`,
            note: "gemini-embedding-001 @ $0.15/1M",
          },
          {
            label: `Total Cost (${data.cost.costLabel})`,
            value: `$${data.cost.totalCostUsd}`,
            note: "Free tier actual: ₦0",
          },
          {
            label: "Last Successful Run",
            value: data.cost.lastSuccessfulRunAt
              ? data.cost.lastSuccessfulRunAt.slice(0, 19).replace("T", " ") + "Z"
              : "None",
            note: data.cost.lastSuccessfulRunId ?? "—",
          },
        ].map((metric) => (
          <div
            key={metric.label}
            style={{
              padding: "16px",
              borderRadius: "12px",
              backgroundColor: "var(--color-surface-container-lowest)",
              border: "1px solid var(--color-outline-variant)",
            }}
          >
            <div
              className="text-label-small"
              style={{ color: "var(--color-on-surface-variant)", marginBottom: "6px" }}
            >
              {metric.label}
            </div>
            <div
              className="text-title-large"
              style={{ color: "var(--color-on-surface)", wordBreak: "break-word" }}
            >
              {metric.value}
            </div>
            <div
              className="text-body-small"
              style={{ color: "var(--color-on-surface-variant)", marginTop: "4px" }}
            >
              {metric.note}
            </div>
          </div>
        ))}
      </section>

      <section style={{ marginBottom: "32px" }}>
        <h2 className="text-title-large" style={{ margin: "0 0 12px 0" }}>
          Knowledge Cards (Quarantined → Due → Current)
        </h2>
        <div
          style={{
            overflowX: "auto",
            borderRadius: "12px",
            border: "1px solid var(--color-outline-variant)",
            backgroundColor: "var(--color-surface-container-lowest)",
          }}
        >
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr
                style={{
                  backgroundColor: "var(--color-surface-container-low)",
                  textAlign: "left",
                }}
              >
                <th className="text-label-large" style={{ padding: "12px" }}>Title</th>
                <th className="text-label-large" style={{ padding: "12px" }}>Owner</th>
                <th className="text-label-large" style={{ padding: "12px" }}>Last Ingested</th>
                <th className="text-label-large" style={{ padding: "12px" }}>Last Confirmed</th>
                <th className="text-label-large" style={{ padding: "12px" }}>Next Review</th>
                <th className="text-label-large" style={{ padding: "12px" }}>State</th>
                {isAdmin ? (
                  <th className="text-label-large" style={{ padding: "12px" }}>Action</th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {data.cards.length === 0 ? (
                <tr>
                  <td
                    colSpan={isAdmin ? 7 : 6}
                    className="text-body-medium"
                    style={{ padding: "20px", color: "var(--color-on-surface-variant)" }}
                  >
                    No cards ingested yet.
                  </td>
                </tr>
              ) : (
                data.cards.map((card) => {
                  const badge = stateBadgeColors(card.state);
                  return (
                    <tr
                      key={card.id}
                      style={{ borderTop: "1px solid var(--color-outline-variant)" }}
                    >
                      <td className="text-body-medium" style={{ padding: "12px" }}>
                        <strong>{card.id}</strong> — {card.title}
                      </td>
                      <td className="text-body-medium" style={{ padding: "12px" }}>
                        {card.owner}
                      </td>
                      <td className="text-body-small" style={{ padding: "12px", whiteSpace: "nowrap" }}>
                        {card.lastIngestedAt.slice(0, 19).replace("T", " ")}Z
                      </td>
                      <td className="text-body-small" style={{ padding: "12px", whiteSpace: "nowrap" }}>
                        {card.lastConfirmedAt}
                      </td>
                      <td className="text-body-small" style={{ padding: "12px", whiteSpace: "nowrap" }}>
                        {card.nextReviewOn}
                      </td>
                      <td className="text-label-medium" style={{ padding: "12px" }}>
                        <span
                          style={{
                            display: "inline-block",
                            padding: "4px 10px",
                            borderRadius: "999px",
                            backgroundColor: badge.bg,
                            color: badge.fg,
                          }}
                        >
                          {card.state}
                        </span>
                      </td>
                      {isAdmin ? (
                        <td className="text-label-medium" style={{ padding: "12px" }}>
                          <Link
                            href={`/admin/cards/${encodeURIComponent(card.id)}/confirm`}
                            style={{ color: "var(--color-primary)" }}
                          >
                            Review & confirm
                          </Link>
                        </td>
                      ) : null}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="text-title-large" style={{ margin: "0 0 12px 0" }}>
          Recent Ingestion Runs
        </h2>
        <div
          style={{
            overflowX: "auto",
            borderRadius: "12px",
            border: "1px solid var(--color-outline-variant)",
            backgroundColor: "var(--color-surface-container-lowest)",
          }}
        >
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr
                style={{
                  backgroundColor: "var(--color-surface-container-low)",
                  textAlign: "left",
                }}
              >
                <th className="text-label-large" style={{ padding: "12px" }}>Started</th>
                <th className="text-label-large" style={{ padding: "12px" }}>Status</th>
                <th className="text-label-large" style={{ padding: "12px" }}>Cards (chk/chg)</th>
                <th className="text-label-large" style={{ padding: "12px" }}>Chunks (del/wrt)</th>
                <th className="text-label-large" style={{ padding: "12px" }}>Calls</th>
                <th className="text-label-large" style={{ padding: "12px" }}>Tokens</th>
                <th className="text-label-large" style={{ padding: "12px" }}>
                  Cost (estimated list price)
                </th>
              </tr>
            </thead>
            <tbody>
              {data.runs.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="text-body-medium"
                    style={{ padding: "20px", color: "var(--color-on-surface-variant)" }}
                  >
                    No ingestion runs recorded yet.
                  </td>
                </tr>
              ) : (
                data.runs.map((run) => (
                  <tr
                    key={run.id}
                    style={{ borderTop: "1px solid var(--color-outline-variant)" }}
                  >
                    <td className="text-body-small" style={{ padding: "12px", whiteSpace: "nowrap" }}>
                      {run.startedAt.slice(0, 19).replace("T", " ")}Z
                    </td>
                    <td className="text-label-medium" style={{ padding: "12px" }}>
                      {run.status}
                    </td>
                    <td className="text-body-small" style={{ padding: "12px" }}>
                      {run.cardsChecked} / {run.cardsChanged}
                    </td>
                    <td className="text-body-small" style={{ padding: "12px" }}>
                      {run.chunksDeleted} / {run.chunksWritten}
                    </td>
                    <td className="text-body-small" style={{ padding: "12px" }}>
                      {run.embeddingCalls}
                    </td>
                    <td className="text-body-small" style={{ padding: "12px" }}>
                      {run.tokens}
                    </td>
                    <td className="text-body-small" style={{ padding: "12px" }}>
                      ${run.costUsd}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
