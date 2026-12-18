import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const app = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");

/** Run the page's initial fetch and header tick against a local API fixture. */
async function dashboard(antigravity) {
  const cards = { style: {}, classList: { toggle() {} } };
  const updated = { classList: { toggle() {} } };
  const elements = { cards, updated, date: {}, clock: {} };
  const snapshot = {
    generatedAt: new Date().toISOString(), refreshSeconds: 60,
    claude: { accounts: [] }, codex: { label: "local" }, antigravity,
  };
  let tick;
  runInNewContext(app, {
    window: { addEventListener() {}, innerWidth: 2560, innerHeight: 720 },
    document: { getElementById: (id) => elements[id], documentElement: { style: { setProperty() {} } } },
    fetch: async () => ({ ok: true, json: async () => snapshot }),
    setInterval(fn, ms) { if (ms === 1000) tick = fn; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  tick();
  return { html: cards.innerHTML, status: updated.textContent };
}

test("Antigravity is absent when the collector has no agy configuration", async () => {
  const { html } = await dashboard(null);
  assert.match(html, /Codex/);
  assert.doesNotMatch(html, /Antigravity/);
});

test("Antigravity shows the provider, account and plan in the standard card header", async () => {
  const { html } = await dashboard({ label: "A & B", plan: "Google AI Pro", data: null });
  assert.match(html, /class="provider">Antigravity<\/span>\s*<span class="account">A &amp; B<\/span>[\s\S]*class="badge">Google AI Pro/);
});

test("Gemini uses two full rows before the paired third-party meters regardless of CLI order", async () => {
  const session = { usedPercent: 23, windowMinutes: 300 };
  const weekly = { usedPercent: 17, windowMinutes: 10080 };
  const { html } = await dashboard({
    label: "local",
    data: {
      groups: [
        { name: "Claude and GPT models", session, weekly },
        { name: "Gemini Models", session, weekly },
      ],
    },
  });
  const [main, other] = html.split("Claude and GPT models");
  assert.match(main, /Session · 5h · Gemini[\s\S]*23<small>%[\s\S]*Weekly · Gemini[\s\S]*17<small>%/);
  assert.equal(main.match(/class="track"/g)?.length, 2);
  assert.equal(other.match(/class="track"/g)?.length, 2);
});

test("Antigravity rounds both main and paired percentages to whole numbers", async () => {
  const { html } = await dashboard({
    data: {
      groups: [
        { name: "Gemini Models", session: { usedPercent: 0.0684 }, weekly: { usedPercent: 23.5 } },
        { name: "Claude and GPT models", session: { usedPercent: 42.4 }, weekly: { usedPercent: 99.999 } },
      ],
    },
  });
  const values = [...html.matchAll(/class="hero[^"]*">([^<]+)<small>%/g)].map((match) => match[1]);
  assert.deepEqual(values, ["0", "24", "42", "100"]);
});

test("the quota card keeps the reset countdown when small usage rounds to zero", async () => {
  const { html, status } = await dashboard({
    plan: "Google AI Pro", error: "agy unavailable",
    data: {
      groups: [
        {
          name: "Gemini Models",
          session: { usedPercent: 0, windowMinutes: 300 },
          weekly: { usedPercent: 0.0684, windowMinutes: 10080, resetsAt: "2099-01-01T00:00:00Z" },
        },
        { name: "Claude & GPT", session: null, weekly: { usedPercent: 100, windowMinutes: 10080 } },
      ],
    },
  });
  assert.match(html, /Google AI Pro/);
  assert.match(html, /Session · 5h · Gemini[\s\S]*no active window[\s\S]*Weekly · Gemini[\s\S]*>0<small>%[\s\S]*resets/);
  assert.match(html, /Claude &amp; GPT[\s\S]*unavailable[\s\S]*100<small>%[\s\S]*reset unknown/);
  assert.match(html, /agy unavailable/);
  assert.match(status, /agy error/);
});

test("a first-read failure shows a diagnostic without inventing a quota", async () => {
  const { html } = await dashboard({ data: null, error: "agy <failed>" });
  assert.match(html, /Antigravity[\s\S]*agy &lt;failed&gt;/);
  assert.doesNotMatch(html, /<small>%/);
});
