import express from "express";
import dotenv from "dotenv";
import path from "path";
import microsoftRoutes from "./routes/microsoft";
import { assistantRouter } from "./routes/assistant";
import { startDailySummaryAutomationJob } from "./jobs/dailySummary";
import { IS_VERCEL } from "./lib/runtimePaths";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const app = express();
const PUBLIC_DIR = path.resolve(process.cwd(), "public");
const ASSISTANT_HTML_PATH = path.join(PUBLIC_DIR, "assistant.html");

app.use(express.json());

// Serve static files from /public (assistant.html, etc.)
app.use(express.static(PUBLIC_DIR));

app.use("/api/mailbox", microsoftRoutes);
app.use("/api/assistant", assistantRouter);

app.get("/connect/microsoft", (_req, res) => {
  res.redirect("/api/mailbox/connect/microsoft");
});

app.get("/connect/microsoft/callback", (req, res) => {
  const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
  res.redirect(`/api/mailbox/connect/microsoft/callback${query}`);
});

// Serve the assistant UI at /assistant
app.get("/assistant", (_req, res) => {
  res.sendFile(ASSISTANT_HTML_PATH);
});

app.get("/focus", (_req, res) => {
  res.sendFile(ASSISTANT_HTML_PATH);
});

app.get("/", (_req, res) => {
  res.send("MS365 Integration Running");
});

const PORT = Number(process.env.PORT ?? 3000);

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`Email Assistant UI -> http://localhost:${PORT}/assistant`);

    if (!IS_VERCEL) {
      startDailySummaryAutomationJob();
    }
  });
}

export default app;
