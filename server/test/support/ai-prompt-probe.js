#!/usr/bin/env node
/* Child process for api.test.js: what does ai.js send to Claude?
 *
 * Loads server/intel/ai.js with a stand-in for @anthropic-ai/sdk (through
 * Module._load) and a fake key, so the "claude" provider is chosen but no
 * request ever leaves the machine. Every messages.create call is captured and
 * printed as JSON on the last line of stdout. Run in its own process because
 * ai.js picks its provider once, at require time.
 */
"use strict";
const Module = require("module");
const path = require("path");

if (process.env.ANTHROPIC_API_KEY !== "fake-key-for-tests") {
  console.error("refusing to run without the fake key: this probe must never reach the real API");
  process.exit(2);
}

const calls = [];
function FakeAnthropic() {
  this.messages = {
    create: async (req) => {
      calls.push(req);
      const tool = req.tools[0].name;
      const input = tool === "record_email"
        ? { subject: "s", body: "b", personalization: [], strength: "ok" }
        : { overview: "o", why_now: "w", product_fit: "p", pain_points: ["x"], angles: ["a"], recommendation: "r" };
      return { content: [{ type: "tool_use", name: tool, input }] };
    },
  };
}
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@anthropic-ai/sdk") return { default: FakeAnthropic };
  return realLoad.apply(this, arguments);
};

const AI = require(path.join(__dirname, "..", "..", "intel", "ai.js"));

// Recorded signals and funding of exactly the kind roadmap item 7 says must
// never be cited: no source, no date.
const company = {
  id: "co_probe", name: "Probe Academy", industry: "Education", sub: "K-12", size: 340, city: "Toronto",
  country: "Canada", desc: "An independent school.", tech: ["Canvas"], pains: ["Teachers lack AI guidance"],
  signals: ["Hiring sales leaders", "Published AI policy"],
  funding: { round: "Series B", amount: "$12M", date: "2026" }, origin: "import",
};
const contact = { id: "pe_probe", name: "Pat Principal", title: "Principal", seniority: "C-Suite", email: "pat@probe.example" };

(async () => {
  const email = await AI.generateEmail(company, contact, { goal: "meeting" });
  const research = await AI.deepResearch(company, contact, {});
  console.log(JSON.stringify({ provider: AI.provider(), emailProvider: email._provider, emailFallback: email._fallback || null,
    researchProvider: research._provider, researchFallback: research._fallback || null,
    calls: calls.map((c) => ({ tool: c.tools[0].name, system: c.system, user: c.messages[0].content })) }));
})().catch((e) => { console.error(e); process.exit(1); });
