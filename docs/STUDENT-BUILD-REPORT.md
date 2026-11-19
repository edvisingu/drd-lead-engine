# Student build report: audit, research and first build-out

**Branch:** `student-build/phase1-safe-parallel`
**Started:** 19 November 2026
**Scope agreed with the team:** Phase 1 fixes, plus the parts of Phase 3 that never send anything (research memory, job queue view, reviewed personal pages). Teammate integrations are parked for now. Dr. D's video approach: **one human-recorded video per segment**, with AI used only for the written brief around it.
**Status of sending:** unchanged. Still **NOT ACTIVATED**. Nothing on this branch arms, sends, or loosens a gate.

This report covers what was found, what was changed and why, what the research says about AI-personalised video, how to use the new pieces, and every concern that needs a human decision.

---

## 1. Summary

| | |
|---|---|
| Frozen files touched | **None.** `consent.js`, `sending.js`, `readiness.js`, `db.js` are byte-identical to `main`. |
| Test suites | 12 (was 11). New: `server/assets.test.js`. |
| Checks passing | **625** on Windows / Node 26 (was 567 measurable; the handoff's "548" was already out of date). The UI suite still **skips** (see §3.2). |
| Mutation-tested | Yes. Each new rule was broken deliberately and the suite went red, then the change was reverted. See §4. |
| Can it send more than before? | No. Every change either delays a send, blocks a send, or does not touch sending. The reasoning for each is in §4. |

What changed, in one line each:

1. `npm run verify` now works on Windows (it failed before running a single check).
2. An out-of-office reply now actually postpones the next step until the person is back. Before, it logged a note and emailed them anyway.
3. A test that would have gone red on 1 December 2026 for no real reason now uses a relative date.
4. Deep research has a per-account memory: reused while fresh, refreshed on request, built on rather than restarted.
5. New **personal pages**: one reviewed web page per prospect, reached from a single `{{asset_link}}` in a plain-text email. It holds the brief, Dr. D's segment video and a booking link.
6. Two new screens: **Job queue** and **Personal pages** (the review queue).

---

## 2. When and how this was done

| Commit | What and why |
|---|---|
| `29ae177` | Windows-portable npm scripts; out-of-office deferral; fixed date time-bomb in `replies.test.js` |
| `2ae368d` | Research memory per account |
| `e7ed326` | Personal asset pages and `{{asset_link}}` |
| `be874c3` | Job queue and Personal pages screens; brand check before paid research |
| *(this file)* | The report |

Method, in order: read the handoff → ran every suite before touching anything → independent code audit → web research on personalised video, deliverability and Canadian law → agreed scope with the team → built in small commits, each with tests that fail without the change → mutation-tested the new rules → exercised the UI in a real browser against a seeded local server → independent code review of the branch.

---

## 3. Audit findings

### 3.1 What is in good shape

- The single sending gate is real. Consent, suppression, caps, identification and the CASL footer all live in `sending.send()` and every path that actually delivers mail goes through it.
- The durable job runner (leases, idempotency keys, bounded retries, DEAD state with alerts) is solid.
- Reply ingestion distinguishes auto-replies, suppresses opt-outs found in reply text, and raises hot-reply alerts.
- Static file serving is an allowlist, so the database and dev token cannot be fetched over HTTP.

### 3.2 Problems found

| # | Finding | Severity | What was done |
|---|---|---|---|
| A1 | `npm run verify` used `NODE_NO_WARNINGS=1 node …`, which is POSIX-only. On Windows it failed before running anything, which blocks Phase 1, task 1 for anyone on Windows. | High (blocks onboarding) | **Fixed.** `node --no-warnings`; the seed script reads `DRD_DEMO=1` from `server/demo.env` via `--env-file`. |
| A2 | The UI flow suite prints `SKIP: playwright-core not installed` and exits 0, so it counts as a pass. The handoff's "548 checks pass" claim therefore depends on the machine. | Medium | **Not changed**: making it fail would block everyone without Playwright. Flagged for a decision (§7, C7). |
| A3 | An out-of-office reply with a return date queued a `campaign.followup` job whose handler only wrote an audit row ("placeholder until sequence steps are built"). Meanwhile the lead's **next step still fired on its original schedule**, into an empty inbox. The Inbox screen told the operator the thread was "auto-snoozed". | Medium (embarrassing send, false UI) | **Fixed**: deferral only, never an extra send. See §4.2. |
| A4 | `replies.test.js` hard-coded `2026-12-01` as a *future* return date. From that day the parser (correctly) returns null and the suite goes red. | Medium (false red in 12 days) | **Fixed**: date is now relative to today. |
| A5 | Deep research regenerated from scratch and billed 4 credits on every call. `research_reports` was written but never read. | Medium (cost, lost context) | **Fixed**: §4.3. |
| A6 | `POST /v1/campaigns/:id/send` is a leftover from the prototype. It never calls a transport, so nothing is emailed, but it marks leads `Contacted`, writes `Sent` conversations, increments `campaigns.sent` and bills credits **without any consent check**. `runStep` increments the same `campaigns.sent` counter, so the two can be confused on dashboards. | Medium (misleading data) | **Not changed.** It sits next to sending, so it is escalated (§7, C3). |
| A7 | The handoff says five brands; `data.js` defines **six** (DRDverse is the roll-up). | Low | Noted for Phase 2's `tenant.json`. |
| A8 | Deterministic copy in `engine.js` is EdVisingU-flavoured. A draft for a soccer club pitched "the focused training cohort offer" and "hiring revenue leaders". | Medium (copy quality) | Not changed. This is exactly why personal pages require human approval. Phase 2's vocabulary neutralisation should cover it. |
| A9 | The default model name `claude-opus-5` in `server/ai.js` is hard-coded. If the account does not have it, every AI call silently falls back to deterministic output (the `_fallback` field records why). | Low | Noted. Set `DRD_MODEL` explicitly in deployment. |
| A10 | The server's access log prints the request path, which includes the `/u/<token>` and now `/p/<token>` secrets. | Low | Noted (§7, C9). Same as existing behaviour for `/u/`. |

---

## 4. What was built, and why each is safe

The handoff's boundary: *nothing you build may cause a message to be sent that the current system would have refused.* Each item below states how it stays inside that line.

### 4.1 Windows-portable scripts

- **Why:** Phase 1, task 1 is "all suites must pass on your machine before you change anything". On Windows they could not run.
- **What:** `package.json` scripts use `node --no-warnings`; `npm run seed` uses `--env-file=server/demo.env` (contains only `DRD_DEMO=1`, which unlocks generating *sample* data that is unsendable by design).
- **Safety:** no runtime behaviour change. `demo.env` is not in the static allowlist so it cannot be served.

### 4.2 Out-of-office actually defers

- **Why:** finding A3.
- **What:** `runStep` in [server/sequences.js](../server/sequences.js) checks for a queued `campaign.followup` marker for the same contact and campaign whose time is still in the future. If one exists, the step is re-queued for that time and nothing is sent. The marker's handler moved from `server.js` into `sequences.registerJobs` and still sends nothing.
- **Why not just make the follow-up handler run the step?** Because `runStep` relies on the job's idempotency key, not on the `sends` table, to stop a step going twice. Running the step from the marker *and* from the lead's own job would send it twice. That is the kind of change that looks like finishing a placeholder and would have broken rule 3.
- **Safety:** it can only delay a send. Exit checks (reply, meeting, suppression) still run first.
- **Tests:** a new end-to-end case: step 1 sends → real out-of-office reply ingested → step 2 comes due while away and does **not** send → it is re-queued after the return date → after return it sends **exactly once**. With the deferral disabled, 3 checks fail.

### 4.3 Research memory per account (Phase 3, item 4)

- **Why:** finding A5, and the handoff calls it "the clearest gap against the better tools in the category".
- **What:** [server/research-memory.js](../server/research-memory.js), wired into `POST /v1/research`:
  - a report younger than 30 days (or `max_age_days`) is returned with `cached: true` and **no credits charged**;
  - `refresh: true` regenerates, and passes the previous conclusions to the model with an instruction to keep what still holds and say what changed;
  - `GET /v1/companies/:id/research` lists the history with conclusions and dates;
  - `POST /v1/emails/generate` uses the remembered report.
- **Safety:** read-side only. It does not decide who may be contacted.
- **Tests:** 7 new checks in `server/test.js`.

### 4.4 Personal pages and `{{asset_link}}`

This is the integration point for the video and AI-personalisation ideas. It is built to the shape the research converged on (§5).

**How it flows**

```
contact with live consent for brand X
  → "Draft from research" uses remembered research to write a brief   (draft)
  → operator edits, adds Dr. D's segment video URL and booking link   (draft)
  → named reviewer clicks "I have read this. Approve"                  (approved)
  → {{asset_link}} now resolves to https://<our domain>/p/<token>
  → the sequence step renders, and goes through the normal gate
  → prospect opens the link: brief, video, "Pick a time", sender identity, opt-out
```

**The rules** (all in [server/assets.js](../server/assets.js)):

1. **Draft until a named person approves.** An approval needs a reviewer name; it is stored with the time. Any edit to an approved page sends it back to draft.
2. **`{{asset_link}}` only resolves for an approved, unexpired page for that brand, for a contact who could still be emailed.** Otherwise it is undefined, and an unresolved merge field is already a hard stop in `sequences.js`. So a template using it **can only send less**: enrolment refuses the contact, and a step that comes due after the page was edited, withdrawn or expired is blocked with a recorded reason.
3. **The page re-checks every time it loads.** A contact who unsubscribed, was suppressed, or lost consent gets "This page is no longer available". No brief, no video.
4. **The opt-out on the page is the same org-wide unsubscribe** as the email's (`/u/<token>`), and the page shows the same sender identification as the CASL footer. If identification is missing, the page is not shown at all.
5. **Video is self-hosted and human-recorded.** Only `https` `.mp4`/`.webm` URLs on our own public host or hosts listed in `DRD_VIDEO_HOSTS`, played in a plain `<video>` element. No YouTube/Vimeo/Loom embed, no avatar, no voice clone.
6. **Minimal measurement.** A page-load count and last-loaded time. Nothing about the visitor. Shown in the UI as an *upper bound*, because mail-security scanners open links too.
7. **The page cannot run script.** The response carries a CSP with `default-src 'none'`, `noindex`, and `no-referrer`. The brief is HTML-escaped.
8. **AI assistance is disclosed** on the page when the research behind the draft came from a model.
9. **Pages expire** (90 days by default, 1–365 configurable) and can be withdrawn at any time.

**API**

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/v1/assets?status=&contact_id=` | List pages, plus the allowed video hosts |
| `POST` | `/v1/assets` | Create a draft. Omit `headline`/`brief` to draft from research. `brand_id` required. |
| `POST` | `/v1/assets/:id` | Edit (returns it to draft) |
| `POST` | `/v1/assets/:id/approve` | `{ "reviewer": "Name" }` |
| `POST` | `/v1/assets/:id/revoke` | `{ "reason": "…" }` |
| `GET` | `/p/:token` | The public page (no session) |

**Tests:** `server/assets.test.js`, 42 checks, including over real HTTP. Two mutations were run: letting drafts resolve (8 checks fail), and skipping the suppression re-check on page load (2 fail).

**Why the table is not in `db.js`:** `db.js` is frozen. `assets.js` creates its own `personal_assets` table with `CREATE TABLE IF NOT EXISTS`. This touches no existing table, trigger or migration, but it *is* a schema addition to the same database, so it is raised for a decision (§7, C1).

### 4.5 Job queue screen (Phase 3, item 1)

- **Why:** overdue, stalled and dead counts were computed but only visible as a small card on Go live.
- **What:** an Operations → **Job queue** screen with a health banner that names the actual cause, counts, dead jobs grouped by kind with the last error, the 100 most recent jobs, and a **Retry** button on dead jobs.
- **Safety:** Retry calls the existing `/v1/jobs/:id/revive`. A revived send step goes back through `runStep` and the gate, so it cannot send anything the gate refuses. The button's tooltip says to fix the cause first.

### 4.6 Personal pages screen

The review queue for §4.4: draft from research, edit headline, brief, video and booking link inline, approve with your name, withdraw with a reason. Verified in a browser against a seeded local server, including the public page a prospect would see.

---

## 5. Research: AI-personalised video and other options

The full brief was produced from web sources on 19 November 2026. Where a source could not be fetched, the claim is marked *unverified* and should be checked before anyone relies on it.

### 5.1 How the tools do it

- **The common pattern is "record once, vary per contact."** Sendspark advertises recording one video and having AI personalise it for thousands of contacts by cloning the presenter's voice to say each name, swapping in the prospect's website as the background, and personalising the thumbnail ([Sendspark pricing](https://www.sendspark.com/pricing)). Pricing at time of research: Solo US$49/mo for 100 dynamic minutes, Growth US$99 for 250 (adds custom domain and API), Team US$299 for 1,000.
- **Full AI avatars** (HeyGen, Synthesia, Tavus) generate the whole video from a script. Tavus's public plans focus on conversational video; zero data retention is listed only on Enterprise ([Tavus pricing](https://www.tavus.io/pricing)). HeyGen's pricing page did not load during research.
- **Email clients do not play video.** Every tool sends a thumbnail or GIF that links to a hosted page *(unverified, but universal in vendor documentation)*.

### 5.2 Does it work?

- Vendors claim large reply-rate lifts. **No independent study isolating video as the variable was found.**
- At ~30 contacts, no campaign can detect a lift statistically. If we test it, it is a small holdout (plain email vs. email + page), judged on replies, not opens.

### 5.3 Deliverability

- Google's sender guidelines require SPF or DKIM, TLS, and a spam rate under 0.30% for all senders; DMARC and one-click unsubscribe for bulk senders (5,000+/day) ([Google](https://support.google.com/mail/answer/81126)). At our volume the risk is complaints and reputation, not the bulk rules.
- The repository's existing research already concluded: **open tracking off by default**; vendor data suggests tracking pixels correlate with worse placement and fewer replies; a shared tracking domain ties our reputation to strangers' ([reports/Smartlead feature gap analysis.md](../reports/Smartlead%20feature%20gap%20analysis.md)).
- Images, multiple links, link shorteners and third-party video domains are widely held to hurt cold email *(industry heuristic, unverified)*.
- **Conclusion:** plain text, one link, our own domain. That is what `{{asset_link}}` produces.

### 5.4 Canadian law and ethics

*Not legal advice. These are the questions to put to counsel.*

- **CASL** governs the commercial electronic message. A landing page is not itself a CEM *(unverified; CRTC guidance did not load)*. The safe course, which is what was built: keep the email's consent logic unchanged, and give the page the same identification and opt-out.
- **PIPEDA**: the ten fair information principles include consent, limiting purpose, and openness ([OPC](https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/pipeda_brief/)). Click or page-load logging is collection of personal information and should be disclosed in the privacy policy. The page says what is recorded.
- **Using a prospect's data to generate content**: lower risk for business contact information and public company facts used consistently with why they were collected; higher if personal data is sent to third-party AI services. Check each vendor's retention and training terms.
- **AI regulation**: ISED's archived AIDA page says Canada has no AI-specific regulatory framework and points to a voluntary code for generative AI ([ISED](https://ised-isde.canada.ca/site/innovation-better-canada/en/artificial-intelligence-and-data-act)). AIDA is believed to have died with Bill C-27 at prorogation in January 2025 *(unverified)*.
- **Deceptive marketing**: the Competition Act's general misleading-representation rules apply. A synthetic "Dr. D" that implies a personal, real-time recording could mislead *(Competition Bureau guidance not retrieved)*.
- **Platform norm**: YouTube requires disclosure of realistic AI content that makes a real person appear to say something they did not ([YouTube](https://support.google.com/youtube/answer/14328491)). It is not law, but it is a sensible standard.
- **An AI avatar of Dr. D** would need his written consent to use his likeness and voice, an approved script, a visible label, and acceptance of the reputational risk of an educator "saying" things he did not say. This is why the team chose human-recorded segment videos.

### 5.5 Options ranked by value against risk

| Rank | Option | Value | Risk | Status |
|---|---|---|---|---|
| 1 | Per-account research memory | High | Low | **Built** (§4.3) |
| 2 | AI reply drafting, human sends | High | Low | Partly exists (Inbox suggested replies); not extended |
| 3 | AI-generated one-page brief per account, linked not attached | Med-high | Low | **Built** as the page brief |
| 4 | Personalised page on our own domain, with opt-out and booking | Med-high | Low-med | **Built** (§4.4) |
| 5 | Booking link on the page | Medium | Low | **Built** (any `https` booking URL) |
| 6 | Intent from our own data (replies, page loads, event sign-ups) | Medium | Low | Page-load count only; not used for scoring yet |
| 7 | **Human-recorded segment video** | Medium | Low | **Supported** (self-hosted MP4/WebM) |
| 8 | Recorded once + AI name insertion (voice clone/lip-sync) | Unproven | Medium | Not built. Needs Dr. D's consent and a label |
| 9 | Full AI avatar of Dr. D | Unproven | Highest | Not built. Pilot only, if ever |

---

## 6. How to use it

### 6.1 Recording and hosting Dr. D's segment videos

1. Dr. D records one short video per segment (for example: Ontario soccer clubs, school athletic departments, college teaching-and-learning). 60–90 seconds, speaking to the segment's problem, no names, so one recording serves every contact in that segment honestly.
2. Export as MP4 (H.264/AAC) or WebM. Keep it small (under ~20 MB).
3. Host it on a domain we control, for example `media.drdsports.com`. Set:
   ```
   DRD_PUBLIC_URL=https://leads.drdsports.com        # already required for unsubscribe links
   DRD_VIDEO_HOSTS=media.drdsports.com               # comma-separated; our public host is always allowed
   ```
4. Paste the file URL into the page's video field. Anything else (YouTube, Vimeo, Loom, `http`, non-video files) is refused with the reason.

*No upload or hosting feature was built.* Hosting is a deployment decision (§7, C6).

### 6.2 Using `{{asset_link}}` in a campaign

```json
{ "step": 1,
  "subject": "{{company}} player records",
  "body": "Hi {{first_name}},\n\nRather than a generic deck, I put together a short page for {{company}}, with a 90-second video:\n\n{{asset_link}}\n\nDr. D" }
```

- Approve a page for every contact **before enrolling** them. Enrolment refuses anyone without one, with `unresolved_template_variable` in the rejection report.
- Keep a follow-up step that does **not** use `{{asset_link}}` if you want it to go out regardless of the page's state.
- `{{asset_link|https://drdsports.com}}` is supported (the existing fallback syntax) but sends the email without a personal page. Use it deliberately or not at all.
- Run the first campaign in Gmail **draft mode**, as the handoff says, and read every message and every page before anything is sent.

### 6.3 Measuring

- Judge on **replies**, not page loads. Page loads include scanners.
- If testing the idea, split the ~30 contacts: half with `{{asset_link}}`, half plain. Expect no statistically meaningful result at that size; treat it as qualitative.

### 6.4 Connecting other projects later

The teammates' work is parked for now, but the contract is simple, so it can be plugged in without touching the sending path:

- **A project that produces video** writes an `https` MP4/WebM to an allowlisted host, then calls `POST /v1/assets` (with an API key) to create a draft with `video_url`. A person still approves it.
- **A project that produces copy or research** calls `POST /v1/assets` with `headline`/`brief`, or writes research that `POST /v1/research` will reuse. A person still approves it.
- Nothing from outside can approve a page or send. Keep it that way.

---

## 7. Concerns and decisions needed

Items marked **Escalate** fall under the handoff's "escalate rather than decide" list.

| # | Concern | Recommendation | Owner |
|---|---|---|---|
| C1 | **Schema outside `db.js`.** `personal_assets` is created by `assets.js`, not by the frozen schema. It touches no existing table or trigger, but it is a schema addition to the same database. | **Escalate.** Either accept it as a module-owned table or move it into `db.js` in a reviewed change. | Andre |
| C2 | **The out-of-office change alters sequence timing.** It only delays sends, and is tested, but it is a behaviour change near sending. | **Escalate** for sign-off. | Andre |
| C3 | **The legacy `POST /v1/campaigns/:id/send` route** marks leads "Contacted" and bills credits with no consent check and no delivery (A6). | **Escalate.** Recommend removing it or making it refuse, so dashboards only count real sends. | Andre |
| C4 | **AI disclosure wording and page-load logging** need legal review alongside the existing CASL review. Also update the privacy policy to mention the page and what it records. | Add to counsel's list. | Andre / counsel |
| C5 | **Reviewer identity is free text.** There are no user accounts, so "approved by" is whatever name is typed. Acceptable for a single operator; not an audit trail between people. | Revisit if more than one person operates the system. | Team |
| C6 | **Video hosting** is not built. Someone needs to pick and configure a host on our own domain. | Decide during Phase 1 DNS work, since it is the same DNS conversation. | Andre |
| C7 | **The UI suite silently skips** without Playwright (A2). New screens were checked manually in a browser, not by an automated suite. | Install `playwright-core` on at least one machine that runs `verify` before commits, or make the skip fail in CI. | Team |
| C8 | **The deterministic drafts are poor for sports clubs** (A8). They are acceptable only because a human must rewrite them. | Fix in Phase 2's vocabulary work, or turn on the Claude provider with an explicit `DRD_MODEL`. | Team |
| C9 | **Tokens in access logs** (A10). Anyone who can read the logs can open a prospect's page or unsubscribe them. | Redact `/u/` and `/p/` tokens in the request log. Low effort; touches `server.js` only. | Next change |
| C10 | **No rate limit on `/p/`** (same as `/u/`). Tokens are 144 bits, so guessing is not practical; this is about load, not secrecy. | Low priority. | — |
| C11 | **Phase order.** The handoff says do not start Phase 3 before Phase 1 has produced real replies. These items were built early by team decision because none of them can send. Phase 2 (whitelabel) has **not** been started and should not be. | Keep Phase 2 parked until real replies exist. | Team |

---

## 8. What still blocks Phase 1

Nothing on this branch moves these. They are operational and belong to other people:

- [ ] Workspace mailbox, SPF, DKIM, DMARC, OAuth credentials (`docs/CAMPAIGN-SETUP.md`)
- [ ] The real list, imported with zero rejections
- [ ] Clearance from external legal counsel and the CPA
- [ ] First campaign run in draft mode, every message read
- [ ] Replies ingested and classified
- [ ] A written note of everything that broke

---

## 9. Verification

| Suite | Checks | Result |
|---|---|---|
| `test` (API integration) | 144 | pass (+9 new: research memory) |
| `stress` | 97 | pass |
| `e2e` | 30 | pass |
| `test:gmail` | 43 | pass |
| `test:runner` | 55 | pass |
| `test:replies` | 56 | pass (date fix) |
| `test:sequences` | 74 | pass (+7 new: out-of-office) |
| `test:calendar` | 26 | pass |
| `test:unsub` | 17 | pass |
| `test:exposure` | 41 | pass |
| `test:assets` | 42 | pass (new suite) |
| `test:ui` | — | **skipped** (Playwright not installed) |
| **Total** | **625** | **0 failed** |

Run on Windows, Node 26.13.1, with `npm run verify`.
