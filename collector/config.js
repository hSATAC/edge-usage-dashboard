import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DEFAULTS = {
  host: "127.0.0.1",
  port: 8790,
  refreshSeconds: 60,
  claude: { command: "cswap", accounts: {} },
  codex: { command: "codex", label: "Codex" },
  antigravity: { enabled: false, command: "agy", label: "personal", plan: null },
  display: { width: 2560, height: 720 },
};

/** Load config.json (path from EDGE_DASHBOARD_CONFIG or repo root), merged over defaults. */
export async function loadConfig() {
  const file = process.env.EDGE_DASHBOARD_CONFIG ?? path.join(ROOT, "config.json");
  let user = {};
  try {
    user = JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") throw new Error(`cannot read ${file}: ${err.message}`);
    console.warn(`no config at ${file}; using defaults (copy config.example.json to config.json)`);
  }
  return {
    ...DEFAULTS,
    ...user,
    claude: { ...DEFAULTS.claude, ...user.claude },
    codex: { ...DEFAULTS.codex, ...user.codex },
    antigravity: { ...DEFAULTS.antigravity, ...user.antigravity },
    display: { ...DEFAULTS.display, ...user.display },
  };
}
