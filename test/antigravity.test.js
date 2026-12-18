import assert from "node:assert/strict";
import test from "node:test";
import { createAntigravityReader } from "../collector/antigravity.js";

const config = { command: "fake-agy" };
const reset = "2026-12-23T14:12:23Z";
const gemini = {
  name: "Gemini Models",
  buckets: [
    { window: "weekly", remaining_fraction: 0.9993163347244263, reset_time: reset },
    { window: "5h", remaining_fraction: 0.75, reset_time: reset },
  ],
};

function report(...groups) {
  return { status: "SUCCESS", usage: { total_tokens: 0 }, command: { name: "usage", data: { groups } } };
}

function reader(payload) {
  return createAntigravityReader(config, async () => ({ stdout: JSON.stringify(payload) }));
}

test("reads both windows by name and keeps sub-percent usage from the JSON fractions", async () => {
  const { groups } = await reader(report(gemini, {
    name: "Claude and GPT models",
    buckets: [{ window: "5h", remaining_fraction: 1 }, { window: "weekly", remaining_fraction: 0 }],
  }))();
  assert.deepEqual(groups, [
    {
      name: "Gemini Models",
      session: { usedPercent: 25, resetsAt: reset, windowMinutes: 300, pace: null },
      weekly: { usedPercent: 0.0684, resetsAt: reset, windowMinutes: 10080, pace: null },
    },
    {
      name: "Claude and GPT models",
      session: { usedPercent: 0, resetsAt: null, windowMinutes: 300, pace: null },
      weekly: { usedPercent: 100, resetsAt: null, windowMinutes: 10080, pace: null },
    },
  ]);
});

test("never interprets a missing fraction or a remaining count as a percentage", async () => {
  const { groups } = await reader(report(gemini, {
    name: "Other models",
    buckets: [{ window: "5h" }, { window: "weekly", remaining_amount: 2 }],
  }))();
  assert.deepEqual(groups[1], { name: "Other models", session: null, weekly: null });
});

test("rejects failed or unusable reports so they cannot replace a good reading", async () => {
  for (const data of [
    { ...report(gemini), status: "ERROR" },
    { status: "SUCCESS", command: { name: "credits" } },
    report(), report({ name: "No limits" }),
    report({ ...gemini, buckets: [{ window: "weekly", remaining_fraction: 1.1 }] }),
    report({ ...gemini, buckets: [{ window: "5h", remaining_fraction: "0" }] }),
  ]) {
    await assert.rejects(reader(data)(), /agy/);
  }
});

test("overlapping reads share a single CLI call and retry after a failure without exposing stderr", async () => {
  const calls = [];
  const read = createAntigravityReader(config, async (command, args) => {
    calls.push([command, ...args]);
    if (calls.length === 1) throw new Error("private diagnostic");
    return { stdout: JSON.stringify(report(gemini)) };
  });
  await assert.rejects(Promise.all([read(), read()]), (err) => err.message.includes("agy") && !err.message.includes("private"));
  const data = await read();
  assert.ok(Number.isFinite(Date.parse(data.fetchedAt)));
  assert.deepEqual(calls, [["fake-agy", "usage", "--json"], ["fake-agy", "usage", "--json"]]);
});
