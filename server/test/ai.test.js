#!/usr/bin/env node
/* The Claude side of server/intel/ai.js, against a stand-in for the API.
 *
 *   node server/test/ai.test.js
 *
 * Nothing here reaches the network: @anthropic-ai/sdk is replaced through
 * Module._load. The stand-in refuses what the real API refuses on current
 * models (a forced tool_choice, thinking budgets, sampling parameters, number
 * limits in a strict schema), because each of those used to end in a silent
 * fall back to template output.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const Module = require("module");
const path = require("path");

process.env.ANTHROPIC_API_KEY = "fake-key-for-tests";
delete process.env.DRD_MODEL;
delete process.env.DRD_CLASSIFY_MODEL;

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? " -- " + detail : "")); }
};

const bad = (msg) => { throw Object.assign(new Error("400 " + msg), { status: 400 }); };
function checkRequest(req) {
  if (req.tool_choice && !["auto", "none"].includes(req.tool_choice.type))
    bad('tool_choice: type "tool" and "any" are not supported for this model.');
  if (req.thinking && req.thinking.type !== "adaptive") bad("thinking.type is not supported");
  for (const k of ["temperature", "top_p", "top_k"]) if (k in req) bad(k + " is not supported");
  const walk = (s) => {
    if (!s || typeof s !== "object") return;
    for (const k of ["minimum", "maximum", "minLength", "maxLength"]) if (k in s) bad("schema keyword " + k);
    if (s.type === "object" && s.additionalProperties !== false) bad("additionalProperties must be false");
    Object.values(s).forEach(walk);
  };
  for (const t of req.tools || []) walk(t.input_schema);
}

const calls = [];
let respond = null; // (request) => message
function FakeAnthropic() {
  this.messages = { create: async (req, opts) => { calls.push({ req, opts }); checkRequest(req); return respond(req); } };
}
const realLoad = Module._load;
Module._load = function (request) {
  if (request === "@anthropic-ai/sdk") return { default: FakeAnthropic };
  return realLoad.apply(this, arguments);
};
const AI = require(path.join(__dirname, "..", "intel", "ai.js"));

const warnings = [];
console.warn = (m) => warnings.push(String(m));
const toolReply = (input) => (req) => ({ stop_reason: "tool_use",
  // Current models can put a thinking block first, so blocks are found by type.
  content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "t", name: req.tools[0].name, input }] });
const reset = (fn) => { calls.length = 0; warnings.length = 0; respond = fn; };

const company = { id: "co_t", name: "Probe Academy", industry: "Education", sub: "K-12", size: 340, city: "Toronto",
  country: "Canada", desc: "A school.", tech: [], pains: ["Lack of guidance"], signals: [], funding: null, buying: 50, icp: 50, opp: 50 };
const contact = { id: "pe_t", name: "Pat Principal", title: "Principal", seniority: "C-Suite", email: "pat@probe.example" };
const INTENT = { intent: "Unsubscribe", confidence: 97, rationale: "r", action: "a", hot: false, auto_reply_safe: false };
const EMAIL = { subject: "s", body: "b", personalization: [], strength: "ok" };
const RESEARCH = { overview: "o", why_now: "w", product_fit: "p", pain_points: ["x"], angles: ["a"], recommendation: "r" };

(async () => {
  console.log("\nModels and request shape");
  reset(toolReply(INTENT));
  let r = await AI.classifyReply("Please remove me");
  ok("a reply is classified by Claude, not the fallback", r._provider === "claude" && !r._fallback, r._fallback);
  ok("classification uses the small model at low effort",
    calls[0].req.model === "claude-haiku-5-5" && calls[0].req.output_config.effort === "low");
  reset(toolReply(EMAIL));
  r = await AI.generateEmail(company, contact, { goal: "meeting" });
  ok("an email is written by Claude", r._provider === "claude" && r.body === "b", r._fallback);
  ok("emails use Opus 5.6", calls[0].req.model === "claude-opus-5-6");
  reset(toolReply(RESEARCH));
  r = await AI.deepResearch(company, contact, {});
  ok("research is written by Claude", r._provider === "claude" && r.overview === "o", r._fallback);
  ok("research uses Opus 5.6", calls[0].req.model === "claude-opus-5-6");
  ok("every call has a time limit", calls.every((c) => c.opts && c.opts.timeout > 0 && c.opts.timeout <= 120000));
  ok("the prompt asks for the tool by name", calls[0].req.system.includes("record_research"));

  console.log("\nAnswers that are not a clean tool call");
  let n = 0;
  reset((req) => (n++ === 0 ? { stop_reason: "end_turn", content: [{ type: "text", text: "Sure!" }] } : toolReply(INTENT)(req)));
  r = await AI.classifyReply("stop");
  ok("prose instead of the tool is tried once more", r._provider === "claude" && calls.length === 2);
  reset(() => ({ stop_reason: "end_turn", content: [{ type: "text", text: "Sure!" }] }));
  r = await AI.classifyReply("stop");
  ok("prose twice falls back", r._provider === "deterministic" && calls.length === 2);
  for (const stop of ["refusal", "max_tokens"]) {
    reset(() => ({ stop_reason: stop, content: [] }));
    r = await AI.generateEmail(company, contact, {});
    ok(stop + " falls back without another paid call", r._provider === "deterministic" && calls.length === 1 && r._fallback.includes(stop));
  }
  reset(toolReply(Object.assign({}, INTENT, { intent: "unsubscribe", confidence: 140 })));
  r = await AI.classifyReply("stop");
  ok("an intent in other capitals is matched, confidence is kept to 0-100", r.intent === "Unsubscribe" && r.confidence === 100);
  reset(toolReply(Object.assign({}, INTENT, { intent: "Delighted" })));
  r = await AI.classifyReply("stop");
  ok("an unknown intent is not stored", r._provider === "deterministic");

  console.log("\nA failing API is visible");
  reset(() => { throw new Error("401 invalid x-api-key"); });
  r = await AI.classifyReply("SECRET-PROSPECT-TEXT");
  ok("the fallback is logged with its reason", warnings.length === 1 && warnings[0].includes("401 invalid x-api-key"));
  ok("the log holds no prospect text", !warnings.join().includes("SECRET-PROSPECT-TEXT"));

  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exitCode = fail ? 1 : 0;
})();
