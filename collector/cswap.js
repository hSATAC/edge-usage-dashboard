import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const FIVE_HOURS = 300;
const SEVEN_DAYS = 10080;

function runCswap(command, args) {
  const result = run(command, args, { timeout: 30_000, maxBuffer: 1 << 20 });
  // If the active identity changes, cswap must receive EOF at its overwrite prompt.
  result.child.stdin.end();
  return result;
}

export function createClaudeReader(cfg, execute = runCswap) {
  let logins = new Map();
  let inFlight;

  async function list() {
    const { stdout } = await execute(cfg.command, ["list", "--json"]);
    const data = JSON.parse(stdout);
    if (data.schemaVersion !== 1) throw new Error(`unexpected cswap schemaVersion ${data.schemaVersion}`);
    return data.accounts.filter((a) => !a.disabled);
  }

  async function readAccounts() {
    const accounts = await list();
    const previous = logins;
    logins = new Map();
    let renewal;
    for (const a of accounts) {
      const key = JSON.stringify([a.number, a.email, a.organizationUuid]);
      // Inactive rows describe the stored login. The active row describes the live login.
      const baseline = a.active && previous.has(key) ? previous.get(key) : a.loginExpiresAt;
      logins.set(key, baseline);
      if (needsLoginSync(a, baseline)) {
        renewal = { key, account: a };
      }
    }
    if (!renewal) return accounts;
    const { key, account } = renewal;
    try {
      await execute(cfg.command, ["add", "--slot", String(account.number)]);
    } catch (err) {
      console.warn(`cswap login sync failed for slot ${account.number}: ${err.message}`);
      return accounts;
    }
    logins.set(key, account.loginExpiresAt);
    return list();
  }

  return function readClaudeAccounts() {
    inFlight ??= readAccounts()
      .then((accounts) => accounts.map((a) => normalize(a, cfg.accounts[a.alias] ?? cfg.accounts[String(a.number)] ?? {})))
      .finally(() => { inFlight = null; });
    return inFlight;
  };
}

function needsLoginSync(a, baseline) {
  if (a.active !== true || a.usageStatus !== "relogin_required") return false;
  if (!Number.isSafeInteger(a.number) || a.number < 1) return false;
  if (!a.email || typeof a.organizationUuid !== "string") return false;
  return a.loginExpiresAt !== baseline && Date.parse(a.loginExpiresAt) > Date.now();
}

function normalize(a, override) {
  // cswap nulls `usage` when the measurement is not decision-grade (e.g. its poll
  // plan just expired) but still ships it as `lastGoodUsage`; stale beats blank.
  const usage = a.usage ?? a.lastGoodUsage ?? {};
  return {
    id: `claude:${a.number}`,
    label: override.label ?? a.alias ?? `account ${a.number}`,
    plan: override.plan ?? null,
    active: a.active === true,
    status: a.usageStatus ?? null,
    session: toWindow(usage.fiveHour, FIVE_HOURS),
    weekly: toWindow(usage.sevenDay, SEVEN_DAYS),
    scoped: (usage.scoped ?? []).map((s) => ({ name: s.name, ...toWindow(s, SEVEN_DAYS) })),
    resetCredits: toResetCredits(usage.resetGrants),
    fetchedAt: a.usageFetchedAt ?? a.lastGoodFetchedAt ?? null,
  };
}

/**
 * Promotional usage-limit resets (Claude Code's `/limit-reset`), projected onto the
 * Codex reset-credit shape: one credit per remaining reset, soonest expiry first.
 * Needs cswap's `usage.resetGrants` setting; null when cswap did not report them
 * or none are left, so the card shows nothing.
 */
function toResetCredits(grants) {
  if (!Array.isArray(grants)) return null;
  const credits = grants
    .filter((g) => !g.paused && g.resetsLeft > 0)
    .flatMap((g) => Array.from({ length: g.resetsLeft }, () => ({ expiresAt: g.endsAt ?? null })))
    .sort((a, b) => (a.expiresAt ?? "").localeCompare(b.expiresAt ?? ""));
  return credits.length ? { available: credits.length, credits } : null;
}

function toWindow(w, windowMinutes) {
  if (!w || typeof w.pct !== "number") return null;
  return {
    usedPercent: w.pct,
    resetsAt: w.resetsAt ?? null,
    windowMinutes,
    pace:
      w.expectedPct === undefined
        ? null
        : {
            expectedPercent: w.expectedPct,
            aheadOfPace: w.aheadOfPace ?? null,
            projectedExhaustionAt: w.projectedExhaustionAt ?? null,
            willLastToReset: w.willLastToReset ?? null,
          },
  };
}
