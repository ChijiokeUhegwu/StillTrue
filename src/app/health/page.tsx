import { db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function checkDatabaseConnection(): Promise<boolean> {
  try {
    await db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export default async function HealthPage() {
  const connected = await checkDatabaseConnection();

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
          padding: "28px 32px",
          borderRadius: "16px",
          backgroundColor: "var(--color-surface-container-lowest)",
          border: "1px solid var(--color-outline-variant)",
          boxShadow: "var(--shadow-soft)",
        }}
      >
        <h1
          className="text-headline-small"
          style={{ margin: "0 0 12px 0", color: "var(--color-on-surface)" }}
        >
          Database Health
        </h1>
        <p
          className="text-title-medium"
          style={{
            margin: 0,
            display: "inline-block",
            padding: "6px 14px",
            borderRadius: "999px",
            backgroundColor: connected
              ? "var(--color-primary-container)"
              : "var(--color-error-container)",
            color: connected
              ? "var(--color-on-primary-container)"
              : "var(--color-on-error-container)",
          }}
        >
          {connected ? "Connected" : "Unavailable"}
        </p>
      </section>
    </main>
  );
}
