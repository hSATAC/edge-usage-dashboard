import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

function runAgy(command, args) {
  const result = run(command, args, { timeout: 20_000 });
  result.child.stdin.end();
  return result;
}

export function createAntigravityReader(cfg, execute = runAgy) {
  let inFlight;

  async function read() {
    let report;
    try {
      const { stdout } = await execute(cfg.command, ["usage", "--json"]);
      report = JSON.parse(stdout);
    } catch (err) {
      // The dashboard serves error messages to browsers. Keep raw CLI output private.
      if (err.code === "ENOENT") throw new Error("agy not found. Check antigravity.command.", { cause: err });
      if (err.killed) throw new Error("agy usage timed out", { cause: err });
      throw new Error("Could not read agy usage --json. Check the CLI version and login.", { cause: err });
    }
    const groups = report?.command?.data?.groups;
    if (report?.status !== "SUCCESS" || report.command?.name !== "usage" || !Array.isArray(groups)) {
      throw new Error("Unexpected agy usage report");
    }
    const quotas = groups.map((group) => {
      if (typeof group?.name !== "string") throw new Error("Missing agy quota group name");
      const buckets = Array.isArray(group.buckets) ? group.buckets : [];
      return {
        name: group.name,
        session: toWindow(buckets.find((b) => b?.window === "5h"), 300),
        weekly: toWindow(buckets.find((b) => b?.window === "weekly"), 10080),
      };
    });
    if (!quotas.some((g) => g.session || g.weekly)) throw new Error("agy reported no percentage quotas");
    return { groups: quotas, fetchedAt: new Date().toISOString() };
  }

  return function readAntigravity() {
    inFlight ??= read().finally(() => { inFlight = null; });
    return inFlight;
  };
}

function toWindow(bucket, windowMinutes) {
  const remaining = bucket?.remaining_fraction;
  if (remaining == null) return null;
  if (!Number.isFinite(remaining) || remaining < 0 || remaining > 1) throw new Error("Invalid agy quota fraction");
  return {
    usedPercent: Number(((1 - remaining) * 100).toFixed(4)),
    resetsAt: typeof bucket.reset_time === "string" && Number.isFinite(Date.parse(bucket.reset_time)) ? bucket.reset_time : null,
    windowMinutes,
    pace: null,
  };
}
