/* Start a test suite with none of the developer's real credentials or
 * auth settings (QA-17, audit finding H1).
 *
 *   require("./support/clean-env.js");   // first line after "use strict"
 *
 * A suite inherits the shell it runs in. With a real GOOGLE_CLIENT_ID and
 * GMAIL_REFRESH_TOKEN exported, a suite that reaches the Gmail or Calendar
 * code would make a real OAuth call; with ANTHROPIC_API_KEY set, research and
 * generation would call Claude (non-deterministic output, real spend); with
 * DRD_ADMIN_PASSWORD or DRD_PUBLIC set, auth behaves differently. These are
 * removed from this process before anything else is loaded (several modules
 * read them at load time). A suite that needs one sets a fake value itself.
 *
 * Only removes; never reads, prints or copies a value.
 * Test-only: excluded from the production image by .dockerignore. */
"use strict";

const NAMES = [
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_CALENDAR_REFRESH", "GMAIL_REFRESH_TOKEN",
  "ANTHROPIC_API_KEY", "DRD_MODEL",
  "DRD_ADMIN_PASSWORD", "DRD_PUBLIC", "DRD_SESSION_SECRET", "DRD_TRUSTED_PROXY_HEADER",
];
// Per-mailbox credential variables (credential_env), e.g. GMAIL_REFRESH_TOKEN_SALES.
const PREFIXES = ["GMAIL_REFRESH_TOKEN_", "GOOGLE_CALENDAR_REFRESH_"];

function scrub(env) {
  const e = env || process.env;
  const removed = [];
  for (const k of Object.keys(e)) {
    if (NAMES.includes(k) || PREFIXES.some((p) => k.startsWith(p))) { delete e[k]; removed.push(k); }
  }
  return removed;
}

scrub();

module.exports = { scrub, NAMES, PREFIXES };
