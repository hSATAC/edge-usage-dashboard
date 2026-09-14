import { spawn } from "node:child_process";
import readline from "node:readline";

const REQUEST_TIMEOUT_MS = 20_000;
const RESTART_DELAY_MS = 5_000;

/**
 * Long-lived JSON-RPC client for `codex app-server` over stdio.
 * The codex CLI owns the ChatGPT token; this only asks it for rate limits.
 */
export class CodexClient {
  #cfg;
  #child = null;
  #nextId = 1;
  #pending = new Map();
  #ready = Promise.reject(new Error("codex app-server not started"));
  #stopped = false;
  #restartTimer = null;
  /** Called with a normalized snapshot whenever the server pushes account/rateLimits/updated. */
  onRateLimits = null;

  constructor(cfg) {
    this.#cfg = cfg;
    this.#ready.catch(() => {});
  }

  start() {
    this.#stopped = false;
    this.#spawn();
  }

  stop() {
    this.#stopped = true;
    clearTimeout(this.#restartTimer);
    this.#child?.kill();
  }

  async readRateLimits() {
    await this.#ready;
    return normalize(await this.#request("account/rateLimits/read", null));
  }

  #spawn() {
    const child = spawn(this.#cfg.command, ["app-server"], { stdio: ["pipe", "pipe", "pipe"] });
    this.#child = child;
    readline.createInterface({ input: child.stdout }).on("line", (line) => this.#onLine(line));
    child.stderr.on("data", (chunk) => process.stderr.write(`[codex] ${chunk}`));
    // Node emits "error" (and not always "exit") when the binary cannot be spawned, so both paths lead to a restart.
    child.on("error", (err) => this.#onDown(child, `failed to start: ${err.message}`));
    child.on("exit", (code) => this.#onDown(child, `exited (${code})`));
    this.#ready = this.#request("initialize", {
      clientInfo: { name: "edge-usage-dashboard", version: "0.1.0" },
    }).then(() => this.#send({ jsonrpc: "2.0", method: "initialized", params: {} }));
    this.#ready.catch((err) => {
      console.error(`codex initialize failed: ${err.message}`);
      child.kill(); // a hung server is restarted through the exit path
    });
  }

  #onDown(child, reason) {
    if (this.#child !== child) return; // already handled (error followed by exit, or a newer child)
    this.#child = null;
    this.#failPending(new Error(`codex app-server ${reason}`));
    this.#ready = Promise.reject(new Error("codex app-server not running"));
    this.#ready.catch(() => {});
    if (this.#stopped || this.#restartTimer) return;
    console.error(`codex app-server ${reason}; restarting in ${RESTART_DELAY_MS / 1000}s`);
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = null;
      this.#spawn();
    }, RESTART_DELAY_MS);
  }

  #onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && this.#pending.has(msg.id)) {
      const { resolve, reject, timer } = this.#pending.get(msg.id);
      this.#pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method === "account/rateLimits/updated" && this.onRateLimits) {
      this.onRateLimits(normalize(msg.params));
    }
  }

  #request(method, params) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, REQUEST_TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  #send(msg) {
    if (!this.#child) throw new Error("codex app-server not running");
    this.#child.stdin.write(JSON.stringify(msg) + "\n");
  }

  #failPending(err) {
    for (const { reject, timer } of this.#pending.values()) {
      clearTimeout(timer);
      reject(err);
    }
    this.#pending.clear();
  }
}

/** Project the app-server response onto the dashboard's window shape. */
function normalize(result) {
  const main = result.rateLimits ?? null;
  const byId = result.rateLimitsByLimitId ?? {};
  const limits = Object.values(byId)
    .filter((l) => l.limitId !== main?.limitId)
    .map((l) => ({
      id: l.limitId,
      name: l.limitName ?? l.limitId,
      primary: toWindow(l.primary),
      secondary: toWindow(l.secondary),
    }));
  return {
    plan: main?.planType ?? null,
    primary: toWindow(main?.primary),
    secondary: toWindow(main?.secondary),
    limits,
    resetCredits: result.rateLimitResetCredits?.availableCount ?? null,
    fetchedAt: new Date().toISOString(),
  };
}

function toWindow(w) {
  if (!w || typeof w.usedPercent !== "number") return null;
  return {
    usedPercent: w.usedPercent,
    resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null,
    windowMinutes: w.windowDurationMins ?? null,
    pace: null,
  };
}
