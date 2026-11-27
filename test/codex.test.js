import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import { CodexClient } from "../collector/codex.js";

const EXPIRED = "failed to fetch codex rate limits: 401 Unauthorized; code: token_expired";
const RATE_LIMITS = {
  rateLimits: { limitId: "codex", planType: "pro", primary: { usedPercent: 1, windowDurationMins: 10080 } },
};
const USAGE = { dailyUsageBuckets: [], summary: { currentStreakDays: 19 } };

/** Exercise the public client through JSON-RPC streams without credentials or network access. */
function setup(t, respond) {
  const requests = [];
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({
    write(chunk, encoding, callback) {
      const message = JSON.parse(chunk.toString());
      callback();
      if (message.id === undefined) return;
      requests.push(message);
      const reply = (result, error) => child.stdout.write(JSON.stringify({ id: message.id, result, error }) + "\n");
      if (message.method === "initialize") reply({});
      else respond(message, reply);
    },
  });
  child.kill = () => {
    child.stdout.end();
    child.stderr.end();
    child.emit("exit", 0);
  };
  const client = new CodexClient({ command: "fake-codex" }, () => child);
  t.after(() => client.stop());
  client.start();
  return { client, requests };
}

test("refreshes expired authentication and reads the upgraded plan", async (t) => {
  let refreshed = false;
  const { client, requests } = setup(t, (message, reply) => {
    if (message.method === "account/read") {
      refreshed = message.params.refreshToken === true;
      reply({ account: { type: "chatgpt", planType: "pro" } });
    } else if (!refreshed) reply(null, { message: EXPIRED });
    else reply(RATE_LIMITS);
  });
  const data = await client.readRateLimits();
  assert.deepEqual({ plan: data.plan, used: data.primary.usedPercent, methods: requests.slice(1).map((r) => r.method) }, {
    plan: "pro", used: 1, methods: ["account/rateLimits/read", "account/read", "account/rateLimits/read"],
  });
});

test("recovers usage history from an unauthorized response", async (t) => {
  let refreshed = false;
  const { client } = setup(t, (message, reply) => {
    if (message.method === "account/read") { refreshed = true; reply({}); }
    else if (!refreshed) reply(null, { message: "GET usage failed: 401 Unauthorized" });
    else reply(USAGE);
  });
  assert.equal((await client.readUsage()).streakDays, 19);
});

test("concurrent rate-limit and usage failures share one authentication refresh", async (t) => {
  let refreshed = false;
  const { client, requests } = setup(t, (message, reply) => {
    if (message.method === "account/read") {
      setImmediate(() => { refreshed = true; reply({}); });
    } else if (!refreshed) reply(null, { message: EXPIRED });
    else reply(message.method === "account/usage/read" ? USAGE : RATE_LIMITS);
  });
  await Promise.all([client.readRateLimits(), client.readUsage()]);
  assert.equal(requests.filter((r) => r.method === "account/read").length, 1);
});

test("a late unauthorized response reuses authentication already refreshed by another read", async (t) => {
  let refreshed = false;
  const { client, requests } = setup(t, (message, reply) => {
    if (message.method === "account/read") { refreshed = true; reply({}); }
    else if (!refreshed && message.method === "account/usage/read") setImmediate(() => reply(null, { message: EXPIRED }));
    else if (!refreshed) reply(null, { message: EXPIRED });
    else reply(message.method === "account/usage/read" ? USAGE : RATE_LIMITS);
  });
  await Promise.all([client.readRateLimits(), client.readUsage()]);
  assert.equal(requests.filter((r) => r.method === "account/read").length, 1);
});

test("retries a read only once when refreshed authentication is still rejected", async (t) => {
  const { client, requests } = setup(t, (message, reply) => {
    if (message.method === "account/read") reply({});
    else reply(null, { message: EXPIRED });
  });
  await assert.rejects(client.readRateLimits(), /token_expired/);
  assert.equal(requests.filter((r) => r.method === "account/rateLimits/read").length, 2);
});

test("reports a failed refresh and allows recovery on the next poll", async (t) => {
  let refreshAttempts = 0;
  const { client } = setup(t, (message, reply) => {
    if (message.method === "account/read") {
      if (++refreshAttempts === 1) reply(null, { message: "refresh service unavailable" });
      else reply({});
    } else if (refreshAttempts < 2) reply(null, { message: EXPIRED });
    else reply(RATE_LIMITS);
  });
  await assert.rejects(client.readRateLimits(), /authentication refresh failed.*refresh service unavailable/);
  assert.equal((await client.readRateLimits()).plan, "pro");
});

test("does not refresh authentication for a rate-limit error", async (t) => {
  const { client, requests } = setup(t, (message, reply) => reply(null, { message: "429 Too Many Requests" }));
  await assert.rejects(client.readRateLimits(), /429 Too Many Requests/);
  assert.equal(requests.filter((r) => r.method === "account/read").length, 0);
});

test("successful polling does not refresh authentication", async (t) => {
  const { client, requests } = setup(t, (message, reply) => reply(RATE_LIMITS));
  await client.readRateLimits();
  assert.equal(requests.filter((r) => r.method === "account/read").length, 0);
});
