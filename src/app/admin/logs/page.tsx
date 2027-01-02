import { Role } from "@prisma/client";
import Link from "next/link";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { SESSION_COOKIE_NAME, getSessionByToken } from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function AdminLogsPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null;
  const session = token ? await getSessionByToken(token) : null;

  // FR-18: ADMIN only — check role server-side in page handler.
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
            Question logs are restricted to ADMIN users.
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

  const logs = await db.questionLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      question: true,
      matches: true,
      outcome: true,
      createdAt: true,
    },
  });

  return (
    <main style={{ maxWidth: "1080px", margin: "0 auto", padding: "32px 24px" }}>
      <h1 className="text-headline-medium" style={{ margin: "0 0 8px 0" }}>
        Question Logs
      </h1>
      <p
        className="text-body-medium"
        style={{ margin: "0 0 24px 0", color: "var(--color-on-surface-variant)" }}
      >
        Screened questions only (retained for 30 days). Showing latest {logs.length}.
      </p>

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
              <th className="text-label-large" style={{ padding: "12px" }}>Time</th>
              <th className="text-label-large" style={{ padding: "12px" }}>Outcome</th>
              <th className="text-label-large" style={{ padding: "12px" }}>Question</th>
              <th className="text-label-large" style={{ padding: "12px" }}>Matches</th>
            </tr>
          </thead>
          <tbody>
            {logs.length === 0 ? (
              <tr>
                <td
                  colSpan={4}
                  className="text-body-medium"
                  style={{ padding: "20px", color: "var(--color-on-surface-variant)" }}
                >
                  No logged questions yet.
                </td>
              </tr>
            ) : (
              logs.map((log) => (
                <tr
                  key={log.id}
                  style={{ borderTop: "1px solid var(--color-outline-variant)" }}
                >
                  <td className="text-body-small" style={{ padding: "12px", whiteSpace: "nowrap" }}>
                    {log.createdAt.toISOString()}
                  </td>
                  <td className="text-label-medium" style={{ padding: "12px" }}>
                    {log.outcome}
                  </td>
                  <td className="text-body-medium" style={{ padding: "12px" }}>
                    {log.question}
                  </td>
                  <td className="text-body-small" style={{ padding: "12px" }}>
                    <code style={{ fontSize: "11px" }}>
                      {JSON.stringify(log.matches)}
                    </code>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </main>
  );
}
