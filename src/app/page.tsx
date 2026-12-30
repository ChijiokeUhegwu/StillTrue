export default function HomePage() {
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
          maxWidth: "560px",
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
            color: "var(--color-primary)",
            margin: "0 0 8px 0",
            letterSpacing: "0.04em",
            textTransform: "uppercase",
          }}
        >
          Capstone Demo · Version 1
        </p>
        <h1
          className="text-headline-large"
          style={{ margin: "0 0 12px 0", color: "var(--color-on-surface)" }}
        >
          StillTrue
        </h1>
        <p
          className="text-body-large"
          style={{
            margin: 0,
            color: "var(--color-on-surface-variant)",
          }}
        >
          Self-maintaining answer desk for the Cooperative. Answers come only
          from approved, current knowledge cards.
        </p>
      </section>
    </main>
  );
}
