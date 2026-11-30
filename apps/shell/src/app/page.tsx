export default function IndexPage() {
  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "column",
        gap: 8,
        textAlign: "center",
        padding: 24,
      }}
    >
      <h1 style={{ fontFamily: "'DM Sans',sans-serif", fontWeight: 600, fontSize: 28 }}>Naelao</h1>
      <p style={{ color: "var(--text2)" }}>Visit your product at /p/&lt;your-product-slug&gt;.</p>
    </div>
  );
}
