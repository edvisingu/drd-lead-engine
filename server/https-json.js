/* One HTTPS request with a JSON response, and a hard deadline.
 *
 * The Gmail, reply-polling and calendar clients each had their own copy of
 * this, with only a 20 s *socket idle* timeout. A response that sent headers
 * and part of a body and then stalled never settled: the Promise hung
 * forever. The job runner runs one tick at a time, so one hung request stopped
 * every later tick. Sends stopped, and so did reply polling, which is how
 * opt-outs arrive, with no alert (independent review IND-3).
 *
 * Now every request settles: it resolves on a complete response, and rejects on
 * a request error, a response error or abort, a response closed before its end,
 * or the total deadline (DRD_HTTP_DEADLINE_MS, default 30 s). A rejection is
 * handled by each caller as an ordinary failure (a send is recorded FAILED and
 * goes to human review on any re-run; a poll is retried on its schedule).
 *
 * https.request is looked up at call time, so tests can stub it.
 */
"use strict";
const https = require("node:https");

function deadlineMs() {
  const n = Number(process.env.DRD_HTTP_DEADLINE_MS);
  return Number.isFinite(n) && n > 0 ? n : 30000;
}

function requestJson({ host, path, method, headers, body, label }) {
  const name = label || host;
  const ms = deadlineMs();
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(v);
    };
    const req = https.request({ host, path, method, headers, timeout: 20000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch (e) {}
        finish(resolve, { status: res.statusCode, json, text });
      });
      res.on("error", (e) => finish(reject, e));
      res.on("aborted", () => finish(reject, new Error(name + " response was aborted")));
      // "close" also follows a normal "end"; by then this is a no-op.
      res.on("close", () => finish(reject, new Error(name + " response closed before it finished")));
    });
    timer = setTimeout(() => {
      finish(reject, new Error(name + " request did not complete within " + ms + " ms"));
      try { req.destroy(); } catch (e) {}
    }, ms);
    req.on("timeout", () => req.destroy(new Error(name + " request timed out")));
    req.on("error", (e) => finish(reject, e));
    if (body) req.write(body);
    req.end();
  });
}

module.exports = { requestJson, deadlineMs };
