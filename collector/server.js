import http from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { loadConfig, ROOT } from "./config.js";
import { createClaudeReader } from "./cswap.js";
import { CodexClient } from "./codex.js";
import { createAntigravityReader } from "./antigravity.js";

const WEB_DIR = path.join(ROOT, "web");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

// account/usage/read is a ChatGPT backend call and its daily buckets change once a day, so it is polled far less often than rate limits.
const USAGE_REFRESH_SECONDS = 600;

const cfg = await loadConfig();
const readClaudeAccounts = createClaudeReader(cfg.claude);
const codex = new CodexClient(cfg.codex);
const readAntigravity = cfg.antigravity.enabled ? createAntigravityReader(cfg.antigravity) : null;

/** Last known good data per provider; errors are reported next to the data, never in place of it. */
const state = {
  generatedAt: null,
  refreshSeconds: cfg.refreshSeconds,
  claude: { accounts: [], error: null, updatedAt: null },
  codex: { label: cfg.codex.label, data: null, usage: null, error: null, updatedAt: null },
  antigravity: readAntigravity ? { label: cfg.antigravity.label, plan: cfg.antigravity.plan, data: null, error: null, updatedAt: null } : null,
};

codex.onRateLimits = (data) => {
  state.codex.data = data;
  state.codex.error = null;
  state.codex.updatedAt = data.fetchedAt;
  log("codex pushed rate limits");
};

async function refresh() {
  if (readAntigravity) refreshAntigravity();
  const [claude, codexResult] = await Promise.allSettled([readClaudeAccounts(), codex.readRateLimits()]);
  if (claude.status === "fulfilled") {
    state.claude = { accounts: claude.value, error: null, updatedAt: new Date().toISOString() };
  } else {
    state.claude.error = claude.reason.message;
    log(`cswap error: ${claude.reason.message}`);
  }
  if (codexResult.status === "fulfilled") {
    state.codex = { ...state.codex, data: codexResult.value, error: null, updatedAt: codexResult.value.fetchedAt };
  } else {
    state.codex.error = codexResult.reason.message;
    log(`codex error: ${codexResult.reason.message}`);
  }
  state.generatedAt = new Date().toISOString();
  log(summary());
}

// Keep the other cards responsive while the CLI checks the account quota.
async function refreshAntigravity() {
  try {
    const data = await readAntigravity();
    state.antigravity = { ...state.antigravity, data, error: null, updatedAt: data.fetchedAt };
  } catch (err) {
    state.antigravity.error = err.message;
    log(`agy error: ${err.message}`);
  }
}

async function refreshUsage() {
  try {
    const usage = await codex.readUsage();
    state.codex.usage = usage; // assigned after the await: refresh() may have replaced state.codex meanwhile
  } catch (err) {
    log(`codex usage error: ${err.message}`);
  }
}

function summary() {
  const c = state.claude.accounts.map((a) => `${a.label} 5h=${a.session?.usedPercent ?? "-"}% 7d=${a.weekly?.usedPercent ?? "-"}%`);
  const x = state.codex.data ? `codex 7d=${state.codex.data.primary?.usedPercent ?? "-"}%` : "codex n/a";
  return [...c, x].join(" | ");
}

function log(msg) {
  console.log(`${new Date().toISOString()} ${msg}`);
}

function serveStatic(urlPath, res) {
  let rel;
  try {
    rel = urlPath === "/" ? "/index.html" : decodeURIComponent(urlPath);
  } catch {
    return send(res, 400, "bad request");
  }
  const file = path.normalize(path.join(WEB_DIR, rel));
  if (!file.startsWith(WEB_DIR + path.sep)) return send(res, 403, "forbidden");
  stat(file)
    .then((s) => {
      if (!s.isFile()) return send(res, 404, "not found");
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
      createReadStream(file).pipe(res);
    })
    .catch(() => send(res, 404, "not found"));
}

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url ?? "/").split("?")[0];
  if (urlPath === "/api/usage.json") return send(res, 200, JSON.stringify(state), MIME[".json"]);
  if (urlPath === "/health") {
    const ok = state.generatedAt !== null;
    return send(res, ok ? 200 : 503, JSON.stringify({ ok, generatedAt: state.generatedAt }), MIME[".json"]);
  }
  serveStatic(urlPath, res);
});

codex.start();
server.listen(cfg.port, cfg.host, () => {
  log(`listening on http://${cfg.host}:${cfg.port}  (refresh every ${cfg.refreshSeconds}s)`);
  refresh();
  refreshUsage();
  setInterval(refresh, cfg.refreshSeconds * 1000);
  setInterval(refreshUsage, USAGE_REFRESH_SECONDS * 1000);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    codex.stop();
    server.close();
    process.exit(0);
  });
}
