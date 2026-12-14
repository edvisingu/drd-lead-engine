/* End a test suite without process.exit() racing handles that are still closing.
 *
 * Calling process.exit() straight after HTTP work (fetch keep-alive sockets,
 * a server that is closing) can abort Node on Windows with
 *   Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c
 * which a tester hit when `npm run verify` stopped after the unsubscribe suite.
 * Instead: set the exit code, close what we opened, and let the process end on
 * its own once those handles have finished closing. If something still holds
 * the event loop open (a job-runner interval, an idle socket), an unref'd timer
 * ends the process after a short grace period, by which time nothing is
 * mid-close.
 *
 * Test-only: excluded from the production image by .dockerignore. */
"use strict";

function finish(code, ...closables) {
  process.exitCode = code;
  for (const c of closables) {
    if (!c) continue;
    try { if (typeof c.closeAllConnections === "function") c.closeAllConnections(); } catch (e) {}
    try { if (typeof c.close === "function") c.close(); } catch (e) {}
  }
  setTimeout(() => process.exit(code), 1500).unref();
}

module.exports = { finish };
