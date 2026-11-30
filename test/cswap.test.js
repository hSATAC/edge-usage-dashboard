import assert from "node:assert/strict";
import test from "node:test";
import { createClaudeReader } from "../collector/cswap.js";

const first = "2098-11-30T00:00:00Z";
const renewed = "2099-01-01T00:00:00Z";
const account = {
  number: 1, email: "user@example.test", organizationUuid: "team", active: true, alias: "work",
  loginExpiresAt: first, usageStatus: "ok", usage: { fiveHour: { pct: 10 } },
};
const stalled = {
  ...account, loginExpiresAt: renewed, usageStatus: "relogin_required", usage: null,
  lastGoodUsage: account.usage, lastGoodFetchedAt: "2026-11-29T00:00:00Z",
};

function setup(onAdd = () => {}) {
  let rows = [account];
  const calls = [];
  const setRows = (...accounts) => { rows = accounts; };
  const read = createClaudeReader({ command: "fake-cswap", accounts: {} }, async (command, args) => {
    assert.equal(command, "fake-cswap");
    calls.push(args.join(" "));
    if (args[0] === "list") return { stdout: JSON.stringify({ schemaVersion: 1, accounts: rows }) };
    assert.deepEqual(args, ["add", "--slot", "1"]);
    await onAdd(setRows);
  });
  return { read, calls, setRows };
}

test("overlapping polls sync a renewed active login once and return the new measurement", async () => {
  const fresh = { ...account, loginExpiresAt: renewed, usage: { fiveHour: { pct: 48 } } };
  const { read, calls, setRows } = setup((set) => set(fresh));
  await read();
  setRows(stalled);
  const results = await Promise.all([read(), read()]);
  assert.deepEqual(results.map(([a]) => a.session.usedPercent), [48, 48]);
  assert.deepEqual(calls, ["list --json", "list --json", "add --slot 1", "list --json"]);
});

test("a new login is recognized even when cswap reports the quarantine a poll later", async () => {
  const { read, calls, setRows } = setup();
  await read();
  setRows({ ...account, loginExpiresAt: renewed });
  await read();
  setRows(stalled);
  const [a] = await read();
  await read();
  assert.equal(a.session.usedPercent, 10);
  assert.equal(a.fetchedAt, stalled.lastGoodFetchedAt);
  assert.deepEqual(calls.filter((call) => call.startsWith("add")), ["add --slot 1"]);
});

test("signing back in after logout can renew an older slot that had no recorded expiry", async () => {
  const { read, calls, setRows } = setup();
  setRows({ ...account, active: false, loginExpiresAt: undefined });
  await read();
  setRows(stalled);
  await read();
  assert.deepEqual(calls, ["list --json", "list --json", "add --slot 1", "list --json"]);
});

test("ordinary polling leaves other logins, accounts and upstream backoff alone", async () => {
  for (const row of [
    { ...stalled, active: false }, { ...stalled, disabled: true },
    { ...stalled, organizationUuid: "other" }, { ...stalled, email: "other@example.test" },
    { ...stalled, loginExpiresAt: first }, { ...stalled, loginExpiresAt: null },
    { ...stalled, loginExpiresAt: "2000-01-01T00:00:00Z" }, { ...stalled, usageStatus: "unavailable" },
  ]) {
    const { read, calls, setRows } = setup();
    await read();
    setRows(row);
    await read();
    assert.deepEqual(calls, ["list --json", "list --json"]);
  }
});

test("a quarantined login at startup needs evidence of a new login before syncing", async () => {
  const { read, calls, setRows } = setup();
  setRows(stalled);
  await read();
  await read();
  assert.deepEqual(calls, ["list --json", "list --json"]);
});

test("a temporary cswap add failure preserves both cards and allows the next poll to retry", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const other = { ...account, number: 2, active: false };
  let attempts = 0;
  const { read, setRows } = setup((set) => {
    if (++attempts === 1) throw new Error("keychain unavailable");
    set({ ...account, loginExpiresAt: renewed }, other);
  });
  await read();
  setRows(stalled, other);
  assert.deepEqual((await read()).map((a) => a.status), ["relogin_required", "ok"]);
  assert.match(warn.mock.calls[0].arguments[0], /keychain unavailable/);
  assert.equal((await read())[0].status, "ok");
});
