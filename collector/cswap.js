import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const FIVE_HOURS = 300;
const SEVEN_DAYS = 10080;

/**
 * Read every managed Claude account through `cswap list --json`.
 * cswap owns the tokens and paces the upstream requests; this only reads its output.
 */
export async function readClaudeAccounts(cfg) {
  const { stdout } = await run(cfg.command, ["list", "--json"], { timeout: 30_000, maxBuffer: 1 << 20 });
  const data = JSON.parse(stdout);
  if (data.schemaVersion !== 1) throw new Error(`unexpected cswap schemaVersion ${data.schemaVersion}`);
  return data.accounts
    .filter((a) => !a.disabled)
    .map((a) => normalize(a, cfg.accounts[a.alias] ?? cfg.accounts[String(a.number)] ?? {}));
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
