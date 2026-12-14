# Decisions

These follow the ADR format from the `engineering:architecture` skill. Each records the context, the decision, the options considered and the consequences. The **Deciders** line says who made the call, or who still needs to.

---

## ADR-001: Refuse the legacy bulk-send route instead of rewiring it

**Status:** Accepted (`929d20d`) · **Date:** 2026-11-20 · **Deciders:** agent; reversible

**Context.**
- `POST /v1/campaigns/:id/send` reported "sent" without delivering anything, skipped the consent gate and billed credits.
- It had no UI caller.

**Options.**
- (A) Rewire it to `sending.send`. Rejected: that adds a second, unscheduled sending path beside the sequence engine.
- (B) Delete it. Clients would get a 404.
- (C) Return 410 with a pointer to the real path. **Chosen**: it is explicit for clients, and writes nothing.

**Consequences.**
- One sending path remains.
- The `test.js` checks that asserted the fake behaviour were replaced. Those checks encoded the bug.

## ADR-002: Duplicate-send guard in `runStep` now; unique index later

**Status:** Accepted (`87d19b0`); index **awaiting approval** (Roadmap A1) · **Deciders:** agent (guard), owner (schema)

**Context.**
- Five reproduced paths sent the same step twice.
- The durable fix is a unique index on `sends`, but `db.js` and `sending.js` are frozen.

**Options.**
- (A) Unique index plus catch in the gate. Durable across processes, but needs approval.
- (B) A check in `runStep` (not frozen) against the `sends` table. **Chosen now.** It is atomic within one process, because there is no `await` between the check and `send()` writing its QUEUED row.
- (C) Leases and fencing only. Insufficient: crashes and revives bypass them.

**How the outcomes map:**

| Prior attempt | Result |
|---|---|
| SENT / DRAFTED | `already_sent`, and the lead's progress is repaired |
| QUEUED / FAILED | ambiguous, so **NeedsReview** with a critical alert, never retried blindly |
| Blocked / NeedsReview lead | terminal |

**Trade-off accepted.**
- Two overlapping runs (a manual drain beside the runner) leave the loser marking the lead NeedsReview and raising a spurious critical alert. The winner then sets the lead back to Active.
- The alternative, an "in flight, ignore" rule, could silently strand a lead after a real crash.

**Consequences.** Until A1 and A2 land, run one process only. A spurious alert also blocks re-arming until A3 lands.

## ADR-003: Never loosen suppression, even to fix false positives

**Status:** Accepted · **Deciders:** agent; the owner may revisit (Roadmap A7)

**Context.**
- The manual inbound route suppresses when "unsubscribe" appears in our own quoted footer.
- Fixing it would suppress less, which the pilot rules forbid without approval.

**Decision.**
- New opt-out detection only **adds** suppressions.
- Existing over-suppression is left in place and escalated.

**Consequences.** Some interested replies that quote our footer are lost. This is reported, not hidden.

## ADR-004: Calendar booking goes through the same eligibility checks

**Status:** Accepted (`093c933`)

**Context.** `sendUpdates=all` means Google emails the contact: a message leaving the system outside the gate.

**Decision.**
- Require the org to be armed and `consent.eligibility()` to pass (calling the frozen function, not changing it).
- Also refuse when a meeting already exists, before any Google call.

**Alternative rejected.** `sendUpdates=none`. Then a booked prospect gets no invite at all, which is worse for the operator and still contacts nobody legitimately.

## ADR-005: Bootstrap the org row on an empty database

**Status:** Accepted (`c3b928d`)

**Context.** A fresh install was unusable without seed-then-purge, and purging can delete real rows.

**Decision.**
- `create()` inserts one disarmed org with no data, only when there are no orgs.
- Readiness still blocks arming until sender identity, a mailbox, consented contacts and a clearance exist.

## ADR-006: Label the UI instead of redesigning it

**Status:** Accepted (`08dec12`)

**Context.** About 24 controls simulate success in live mode.

**Options.**
- (A) Wire each one to the API. That is new features, out of scope.
- (B) Hide them. That loses the demo value.
- (C) Label honestly: a "partly sample" pill and banner, "not saved to the server" toasts, and accurate reply and meeting wording. **Chosen.**

## ADR-007: Hard deadline on every Google HTTP call

**Status:** Accepted (`154c49a`)

**Context.** A stalled response hung the runner, which runs one tick at a time.

**Decision.** One helper, `https-json.js`, settles every request: it resolves on a complete response and rejects on an error, an abort, an early close or a 30 s deadline.

**Consequences.**
- A slow-but-valid Gmail call over 30 s now records FAILED, then NeedsReview on any re-run.
- The deadline is configurable (`DRD_HTTP_DEADLINE_MS`).

## ADR-008: CSRF via Origin and content-type for ambient credentials only

**Status:** Accepted (`2d9b951`)

**Options.**
- Tokens: need client changes.
- SameSite=Strict: breaks top-level navigation flows.
- Origin plus JSON-only: **chosen**.

**Scope.** Cookie and loopback callers on non-public routes. Bearer API clients are unaffected, so legitimate API use is unchanged.

## ADR-009: Sandbox all verification

**Status:** Accepted (`39c2630`)

**Decision.**
- Every test and server run in this work used `scripts/sandbox.sh`: `env -i`, dummy `.env.test`, no proxy, throwaway databases under `tmp/`.
- No Gmail, Calendar or AI calls were made; Gmail and Calendar were stubbed at `node:https`.

## ADR-010: Do not push

**Status:** Superseded (same day) · **Deciders:** the user's instruction

- A stop hook requested a push. The user's instructions said not to push unless asked, and this environment only permits pushing to `student-build/phase1-safe-parallel`.
- Commits stayed local on `pilot-readiness/2026-11-19` until the owner asked for a push ("approve A1 to A3 and push the branch").
- That branch was then fast-forwarded into `student-build/phase1-safe-parallel`, which is where all work now lives. Pushes still happen only when the owner asks.

## ADR-011: Campaign numbers come from the send log, not counters

**Status:** Accepted (`119e981`)

**Context.**
- `campaigns.sent` counted drafts, and the legacy route inflated it.

**Decision.**
- `sequences.sendCounts()` reads the `sends` table. That is the gate's own
  record, so it can't drift.
- The counter remains, for delivered mail only.

**Consequence.** Demo campaigns show 0 sent, which is true.

## ADR-012: Revocable sessions in a module-owned table

**Status:** Accepted (`119e981`)

**Context.**
- Logout must end a session server-side.
- `db.js` is frozen.

**Decision.**
- `server/api/sessions.js` owns `session_revocations`, created with
  `CREATE TABLE IF NOT EXISTS`, the same pattern as `personal_assets`.
- It holds random ids and expiry times only.

**Consequence.** Old-format cookies are refused, so everyone signs in once.

## ADR-013: Resume, not re-enrol

**Status:** Accepted (`9398d95`)

**Context.** Stopped leads had no way back except SQL.

**Decision.** A resume route with four guards:
- a reason, which is audited;
- the campaign must be Active and sending armed;
- the contact must pass `consent.eligibility`;
- an explicit mailbox decision for an unclear earlier attempt.

Re-enrol stays refused, so enrolment keeps meaning "first contact".

## ADR-014: Split routes, verify by behaviour

**Status:** Accepted (`6d05082`)

**Decision.**
- Routes move verbatim into `server/routes/`, registered in the original
  order.
- Each module checks its helpers at startup.

**Verification.**
- All 87 routes return the same status before and after.
- The full suite caught one moved relative `require`, which a status
  comparison alone missed.

## ADR-015: Trust a proxy client-IP header only when configured

**Status:** Accepted (`bd402a6`)

**Decision.**
- `DRD_TRUSTED_PROXY_HEADER` (for example `fly-client-ip`) keys the login
  throttle on the real client address.
- When it is unset, the header is ignored, because it is client-controlled
  when the app is reachable directly.

## ADR-016: Vendor client libraries; do not adopt a framework

**Status:** Accepted · **Date:** 2026-12-05 · **Deciders:** the owner asked for the libraries; agent chose how

**Context.**
- The owner asked to use a list of UI resources: React component kits (React Bits, Watermelon UI, KokonutUI), landing-page template libraries, Apache ECharts, Anime.js and others.
- The client is vanilla JavaScript with no build step. The CSP allows scripts from the app's own origin only (`script-src 'self'`). `package.json` has no runtime dependencies, and CI enforces that.

**Options.**
- (A) Adopt React and Tailwind to use the component kits. Rejected for now: a rewrite of a 150 KB client plus a build step, before the pilot.
- (B) Load libraries from a CDN. Rejected: it widens the CSP to a third-party origin.
- (C) Vendor the framework-agnostic ones into `vendor/`, served by exact path. **Chosen** for Apache ECharts 5.6.0 (the "common" build) and Anime.js 3.2.2.

**Consequences.**
- ECharts is fetched only when a screen with a chart opens; Anime.js (17 KB) loads everywhere. Both are inlined into `dist/drd-lead-engine.html`.
- Charts are disposed before every re-render. A UI check counts live chart instances, which fails if disposal is removed.
- Animation honours `prefers-reduced-motion` and never runs on Go live.
- Provenance, checksums, licences and the update procedure are in `client/vendor/README.md`.
- Still no npm runtime dependencies.

**Follow-up, the design-libraries brief (5 December).** The owner's brief listed four items in priority order:
1. **Apache ECharts:** done. It added a conversion funnel and weekly replies and meetings to Analytics. "Leads by source" is the pipeline chart's Leads series. "Leads over time" is not drawn, because the data model has no lead capture date and the brief rules out data-model changes.
2. **A React component library (KokonutUI, Watermelon UI or React Bits):** skipped as the brief instructs, because the front end is not React.
3. **Taste Skill and Impeccable, for a landing-page design pass:** not applied. This repository has no landing page or public sign-up form; it holds the operator dashboard and prospect pages only. Building a landing page would be new product, which the brief rules out ("additions, not a rewrite").
4. **Anime.js:** done. All motion is 300 ms or less, plus form success and error feedback.

The brief's `npm install` lines were met by vendoring the same packages from the npm registry, integrity checked. A browser cannot load `node_modules` without a bundler, which this app deliberately lacks. GetLayers, UberDesigner, MotionSites, Puncta and vgpu were not used, as the brief says.

**Follow-up, 8 December: TechText.** The owner supplied a React Bits `TechText` usage snippet. The React source could not be fetched here (reactbits.dev is unreachable, and the npm package named `react-bits` is an unrelated 2022 library), and this client has no React. So `client/techtext.js` is an original vanilla component that takes the same option names. It is used once, as the decorative, `aria-hidden` hero on the sign-in screen. It is static under reduced motion, and destroyed on sign-in so no animation loop runs behind the app.

**Follow-up, 8 December: React component designs.** The owner supplied six React components and a recharts analytics page. Each was rebuilt in vanilla JS in `client/components.js` and placed where it does a real job:

| Supplied | Became |
|---|---|
| CommandSearch | The **Find** palette in the top bar. Press F or Cmd/Ctrl+K to reach every screen and the tour. |
| FluidTabs | The Inbox status tabs, with a sliding indicator. |
| FilterDisclosure | The Inbox **Filter by intent** chips. |
| InlineEditCard | **Sender identity** on Settings, on the existing `PATCH /v1/org`. Go live's check now links to it. |
| FeatureTour | A five-step engine tour. It opens only on request. |
| recharts AnalyticsPage | Its layout only: metric cards with sparklines and an area chart, drawn with the existing ECharts. |
| ContextualAIBar | **Not used.** It is a music-editing toolbar (cut, timer, vocals, audio), and a "Refine with AI" bar would imply AI features that are not switched on. |

No backend change.

**Follow-up, 9 December: "add as many components as possible" from React Bits, Watermelon UI, KokonutUI, ECharts, Anime.js and vgpu.**
- All three sites are reachable now. All three are React + Tailwind (React Bits and KokonutUI also use Motion and shadcn), so, as above, each design was rebuilt in vanilla JS in `client/components.js` on the app's own tokens. No library code was copied.
- KokonutUI states it is MIT. React Bits' README states MIT + Commons Clause.
- The bar for inclusion was the same as before: a component goes in only where it does a job on a screen that exists.

| Source | Component | Became |
|---|---|---|
| React Bits | Hold Button | **Hold to arm sending** (Go live), **Hold to suppress** (Inbox), **Hold to reset demo workspace** (Settings; replaces `confirm()`). A plain click only explains the gesture. Space or Enter can be held from the keyboard. |
| React Bits | Swipe Toast | Every toast: a fuse that burns down to dismissal, paused on hover and focus, a close button, and swipe to dismiss. Lasts 4.2 s instead of 2.8 s. |
| KokonutUI | promise toast | **Re-run checks** and **Save reply to thread** show one toast that runs (with a stopwatch) and then becomes the result. |
| React Bits | Status Mark | A pass, fail, unverified or running shape on every Go live check, in toasts and in the save pill, so a state never depends on colour alone. |
| KokonutUI | inline alert with retry | A failed load on Go live, Job queue or Personal pages is said in place, with **Try again**. These screens used to spin forever behind a toast that disappeared. |
| KokonutUI | save-status pill | The Settings sender-identity card says *Saving…*, *Saved legal name · 3:42 PM* or *Not saved*. |
| React Bits | Warm Tooltip | Dotted-underline definitions for the product's jargon: ICP, outbound fit (and Roll-up), blocking check, autopilot, PARTLY SAMPLE. Shown on hover and on keyboard focus; Escape hides them. |
| React Bits | Animated List | Inbox keyboard triage. `j`/`k` from anywhere on the screen and arrows inside the list move between threads, with a selection marker that glides between rows. Rows are focusable and open with Enter. |
| React Bits | Gradual Blur | The inbox thread list, the thread pane and drawer bodies fade at the bottom while more content is below. |

**Not used, and why.**
- **React Bits decorative components** (backgrounds, cursor effects, glitch, scramble and other text effects): they would restore the generated-dashboard look the 9 December redesign removed. They have no job on an operations screen.
- **Watermelon UI:** its component list and licence could not be read (rendered client-side; no licence on the pages fetched).
- **vgpu:** unverified provenance, and WebGPU 3D has no job here.
- **ECharts and Anime.js:** already vendored and in use (above). Anime.js now also drives the inbox glide.

The UI suite gained four checks: a plain click on Arm does not arm, toasts can be dismissed, every readiness check carries a status shape, and `j`/`k` move between threads. No backend change.

