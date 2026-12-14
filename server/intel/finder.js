"use strict";
/* The Lead Finder: turns a public directory page into import rows (issue #13).
 *
 * Leads come from directories that school boards and athletics federations
 * publish themselves (docs/NEXT-STEPS.md, "Where leads come from instead"),
 * never from a bought database. Such an address can carry the
 * implied_publication basis, and consent.js accepts that basis only with all
 * four of these:
 *
 *   source_url                 the page the address is published on
 *   evidence_ref               a saved copy of that page (PDF or HTML snapshot)
 *   role_relevance             why our message concerns this person's role
 *   anti_solicitation_checked  the page carries no notice refusing unsolicited mail
 *
 * This module only produces rows. It never writes to the database: rows go
 * through /v1/import like any other file, so consent.js, the suppression
 * list and the importer all apply to them. Nothing here routes around them.
 *
 * Everything below is pure (HTML in, rows out) so it can be tested without a
 * network. Fetching, robots.txt and saving evidence live in
 * scripts/find-leads.js.
 */

const crypto = require("node:crypto");

// ---------------------------------------------------------------- html text

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", rsquo: "'", lsquo: "'" };
function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENTITIES ? ENTITIES[n.toLowerCase()] : m));
}

/* Cloudflare's email protection, common on school sites: the address is
 * hex-encoded and XORed with its first byte. Decoding it recovers an address
 * the page publishes to every human visitor. */
function decodeCfEmail(hex) {
  if (!/^[0-9a-f]{4,}$/i.test(hex) || hex.length % 2) return null;
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

/* The page as lines of visible text, one line per block. Table cells become
 * " | " so a row reads "Name | Title | email". Script, style and template
 * content are dropped; Cloudflare-protected and mailto addresses are turned
 * back into plain text first. */
function toLines(html) {
  let s = String(html || "");
  s = s.replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ");
  s = s.replace(/<[^>]*\bdata-cfemail="([0-9a-f]+)"[^>]*>[\s\S]*?<\/[a-z]+>/gi, (m, hex) => " " + (decodeCfEmail(hex) || "") + " ");
  s = s.replace(/<a\b[^>]*href="mailto:([^"?]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi, (m, addr, inner) => {
    const text = inner.replace(/<[^>]+>/g, " ").trim();
    const a = decodeURIComponent(addr).trim();
    return " " + (text && !text.includes("@") ? text + " " : "") + a + " ";
  });
  s = s.replace(/<\/(td|th)>/gi, " | ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/?(tr|li|p|div|h[1-6]|dt|dd|section|article|header|footer|table|ul|ol|address|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(s)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").replace(/(\s*\|\s*)+$/, "").replace(/^(\s*\|\s*)+/, "").trim())
    .filter(Boolean);
}

function pageText(html) { return toLines(html).join("\n"); }

/* The page's own heading, when it names a role: a directory titled "School
 * Board Athletic / PE District Contacts" publishes everyone on it in that
 * role, even where a card gives only a district. */
function pageRole(html) {
  for (const m of String(html || "").matchAll(/<h([12])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const t = decodeEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (looksLikeTitle(t)) return t;
  }
  return "";
}

function pageTitle(html) {
  const og = /<meta[^>]+property="og:site_name"[^>]+content="([^"]+)"/i.exec(html || "");
  if (og) return decodeEntities(og[1]).trim();
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html || "");
  return t ? decodeEntities(t[1]).replace(/\s+/g, " ").trim() : "";
}

// ---------------------------------------------------------------- addresses

// "name [at] board [dot] ca", "name (at) board.ca", "name AT board DOT ca".
function deobfuscate(line) {
  return line
    .replace(/\s*[[(]\s*at\s*[\])]\s*/gi, "@")
    .replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, ".")
    .replace(/(\w)\s+AT\s+(\w[\w-]*)\s+DOT\s+(\w)/g, "$1@$2.$3");
}

const EMAIL_IN_TEXT = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+/g;

// ---------------------------------------------------------------- people

const TITLE_WORDS = /\b(director|coordinator|co-ordinator|convenor|convener|coach|athletic|athletics|sports?|principal|teacher|manager|president|vice[- ]president|secretary|treasurer|chair|commissioner|consultant|officer|administrator|superintendent|trustee|lead|head|dean|registrar|supervisor|assistant|executive|program|physical education|phys\.? ?ed|liaison|representative|rep|clerk|specialist|technician|analyst|counsell?or|librarian|nurse|attendant)\b/i;
const NOT_A_NAME = /\b(boys|girls|men's|women's|junior|senior|varsity|basketball|soccer|football|hockey|volleyball|baseball|softball|rugby|track|cross[- ]country|swimming|tennis|badminton|wrestling|curling|golf|lacrosse|school|board|district|association|federation|office|department|athletics|secondary|elementary|middle|high|academy|college|university|phone|fax|email|e-mail|tel|ext|contact|website|address|street|road|avenue|suite|box|region|zone|league|council|committee|staff|directory|general|inquiries|info)\b/i;

function looksLikeName(s) {
  const t = String(s || "").replace(/^(mr|mrs|ms|miss|dr|prof)\.?\s+/i, "").trim();
  if (!t || t.length > 60 || /[@\d|:/]/.test(t)) return false;
  if (NOT_A_NAME.test(t) || TITLE_WORDS.test(t)) return false;
  const words = t.split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  return words.every((w) => /^[A-Z][A-Za-z'’.-]*$/.test(w) || /^(de|van|von|der|la|le|da|di|du|st\.?)$/i.test(w));
}

function looksLikeTitle(s) {
  const t = String(s || "").trim();
  // "North Shore Secondary Schools Athletic Association" is an organisation,
  // not a role, though it carries a role word.
  if (/\b(association|board|federation|league|council|schools?|district|society|club|inc\.?|ltd\.?)$/i.test(t)) return false;
  return !!t && t.length <= 90 && !/[@]/.test(t) && TITLE_WORDS.test(t);
}

/* The pieces of a line, with the address removed: its table cells, and for
 * a cell that is neither a name nor a title as a whole ("Maria Santos,
 * Athletic Director"), its comma-, dash- or colon-separated parts. A cell
 * that is a title as a whole stays whole: "Head Coach, Senior Boys
 * Basketball" is one title, not a title and a name. */
function pieces(line, email) {
  const clean = (p) => p.replace(/^(e-?mail|email|tel|phone)\b\.?:?/i, "").trim();
  const out = [];
  for (const cell of line.split(email).join(" ").split(/\s+\|\s+|\s{2,}/).map(clean).filter(Boolean)) {
    if (looksLikeName(cell) || looksLikeTitle(cell)) { out.push(cell); continue; }
    out.push(...cell.split(/\s+[-–—]\s+|,\s+|:\s+/).map(clean).filter(Boolean));
  }
  return out;
}

/* Every address on the page, with the name and title published beside it.
 * "Beside" means the same line (a table row, a list item), or failing that
 * the lines above it back to the previous address: a staff card is name,
 * title, then address, phone and fax lines, then the email. */
function extract(html) {
  const lines = toLines(html).map(deobfuscate);
  const out = [], seen = new Set();
  lines.forEach((line, i) => {
    const found = line.match(EMAIL_IN_TEXT) || [];
    for (const raw of found) {
      const email = raw.replace(/^[.'-]+|[.'-]+$/g, "").toLowerCase();
      if (seen.has(email)) continue;
      seen.add(email);
      let name = "", title = "";
      const own = pieces(line, raw);
      // Same line first, then up to three lines above, nearest first. Stop
      // at a line holding another address: that belongs to someone else.
      const context = [own];
      for (let k = i - 1; k >= Math.max(0, i - 12); k--) {
        if (EMAIL_IN_TEXT.test(lines[k])) { EMAIL_IN_TEXT.lastIndex = 0; break; }
        EMAIL_IN_TEXT.lastIndex = 0;
        context.push(pieces(lines[k], "\u0000"));
      }
      for (const group of context) {
        for (const p of group) {
          if (!name && looksLikeName(p)) name = p.replace(/^(mr|mrs|ms|miss|dr|prof)\.?\s+/i, "");
          else if (!title && looksLikeTitle(p)) title = p;
        }
        if (name && title) break;
      }
      out.push({ email, name, title, line });
    }
  });
  return out;
}

// ---------------------------------------------------------------- refusals

/* Statements that refuse unsolicited messages, or limit what published
 * addresses may be used for. Any one of them on the page means
 * implied_publication does not hold, so the whole page is refused. The list
 * errs towards refusing: a false match costs a page; a missed one costs a
 * send to someone who said no. */
const REFUSALS = [
  /\bunsolicited\b[^.\n]{0,80}\b(not|no|prohibited|refuse|decline|will not|won't)\b/i,
  /\b(not|no|prohibited|refuse|do not send|don't send)\b[^.\n]{0,60}\bunsolicited\b/i,
  /\b(do not|don't|must not|may not|shall not|should not|cannot|not to)\b[^.\n]{0,40}\b(solicit|market|advertis|spam|commercial)/i,
  /\bno\s+(solicitation|soliciting|solicitors|commercial (e-?mail|messages?|electronic messages?)|marketing|spam)\b/i,
  /\b(not|never)\b[^.\n]{0,25}\b(be )?used\b[^.\n]{0,30}\b(commercial|marketing|solicitation|advertising|promotional|mailing list)/i,
  /\b(do(es)? not|don't) consent to (receive|receiving|being contacted)/i,
  /\bsolicitations?\b[^.\n]{0,30}\b(not|prohibited)\b/i,
  /\b(for )?internal use only\b/i,
  /\bnot for (commercial|marketing|solicitation)/i,
];

/* null when the page carries no refusal; otherwise the sentence that does. */
function findRefusal(text) {
  for (const re of REFUSALS) {
    const m = re.exec(text);
    if (m) {
      const start = Math.max(0, text.lastIndexOf("\n", m.index) + 1);
      const end = text.indexOf("\n", m.index + m[0].length);
      return text.slice(start, end < 0 ? undefined : end).trim().slice(0, 240);
    }
  }
  return null;
}

// ---------------------------------------------------------------- roles

/* A title is relevant to a brand when it shares a meaningful word with one
 * of the buyer roles in that brand's ICPs, or with roles passed explicitly.
 * Words like "director" alone are too common to count. */
const WEAK = new Set(["director", "assistant", "head", "of", "and", "the", "vp", "avp", "officer", "manager", "lead", "&", "executive", "senior", "associate"]);
const STEMS = { athletics: "athletic", sports: "sport", coaching: "coach", coaches: "coach", programs: "program" };
const stem = (w) => STEMS[w] || w;
function roleWords(roles) {
  const words = new Set();
  for (const r of roles || []) {
    for (const w of String(r).toLowerCase().split(/[^a-z]+/)) if (w.length > 2 && !WEAK.has(w)) words.add(stem(w));
  }
  return words;
}

function roleMatch(title, roles) {
  const words = roleWords(roles);
  const t = String(title || "").toLowerCase().split(/[^a-z]+/).map(stem);
  const hit = t.find((w) => words.has(w));
  if (hit) return hit;
  // An exact role named in full still counts, weak words and all.
  const lower = String(title || "").toLowerCase();
  return (roles || []).find((r) => r && lower.includes(String(r).toLowerCase())) || null;
}

function brandRoles(brand) {
  return [...new Set((brand && brand.icps || []).flatMap((i) => i.buyers || []))];
}

// ---------------------------------------------------------------- rows

const ROLE_ACCOUNTS = /^(info|admin|office|contact|hello|general|reception|enquiries|inquiries|webmaster|noreply|no-reply|postmaster)@/;

/* One directory page in, import rows and a report out.
 *
 * page:  { url, html, fetchedAt, evidenceRef }
 * opts:  { brand, roles, company, offer, country, city }
 *
 * Each candidate becomes a row, or a skip with its reason. A page carrying a
 * refusal produces no rows at all. */
function rowsFromPage(page, opts) {
  const o = opts || {};
  // The brand's ICP buyer roles, plus any passed in (--roles), which add to
  // them rather than replace them.
  const roles = brandRoles(o.brand).concat(o.roles || []);
  const text = pageText(page.html);
  const refusal = findRefusal(text);
  const candidates = extract(page.html);
  const heading = pageRole(page.html);
  const company = o.company || pageTitle(page.html) || hostOf(page.url);
  const brandName = (o.brand && o.brand.name) || "our";
  const offer = o.offer || (o.brand && o.brand.tagline) || "";
  const capturedAt = new Date(page.fetchedAt || Date.now()).toISOString().slice(0, 10);

  const rows = [], skipped = [];
  if (refusal) {
    candidates.forEach((c) => skipped.push({ email: c.email, reason: "page_refuses_unsolicited", detail: refusal }));
    return { rows, skipped, refusal, company, candidates: candidates.length };
  }
  if (!page.evidenceRef) {
    candidates.forEach((c) => skipped.push({ email: c.email, reason: "no_evidence_saved" }));
    return { rows, skipped, refusal, company, candidates: candidates.length };
  }
  for (const c of candidates) {
    if (ROLE_ACCOUNTS.test(c.email)) { skipped.push({ email: c.email, reason: "shared_mailbox", detail: c.line }); continue; }
    if (!c.name) { skipped.push({ email: c.email, reason: "no_name_published", detail: c.line }); continue; }
    // The person's own title first; the page heading only when the card has none.
    const title = c.title || heading;
    const titleSource = c.title && c.title !== heading ? "as " + c.title : "in the list \"" + heading + "\"";
    if (!title) { skipped.push({ email: c.email, reason: "no_role_published", detail: c.line }); continue; }
    const hit = roleMatch(title, roles);
    if (!hit) { skipped.push({ email: c.email, reason: "role_not_relevant", detail: title }); continue; }
    rows.push({
      email: c.email,
      name: c.name,
      title,
      company,
      domain: c.email.split("@")[1],
      industry: o.industry || "",
      country: o.country || "",
      city: o.city || "",
      linkedin: "",
      phone: "",
      consent_basis: "implied_publication",
      consent_captured_at: capturedAt,
      consent_source: page.url,
      consent_evidence: page.evidenceRef,
      role_relevance: "Published on " + company + "'s own directory " + titleSource +
        "; " + brandName + " message concerns that role (" + hit + ")" + (offer ? ": " + offer : ""),
      anti_solicitation_checked: "yes",
    });
  }
  return { rows, skipped, refusal, company, candidates: candidates.length };
}

const CSV_COLUMNS = ["email", "name", "title", "company", "domain", "industry", "country", "city", "linkedin", "phone",
  "consent_basis", "consent_captured_at", "consent_source", "consent_evidence", "role_relevance", "anti_solicitation_checked"];

function csvCell(v) {
  const s = String(v == null ? "" : v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(rows) {
  return [CSV_COLUMNS.join(",")].concat(rows.map((r) => CSV_COLUMNS.map((k) => csvCell(r[k])).join(","))).join("\n") + "\n";
}

function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch (e) { return ""; } }

/* A name for the evidence file: host, date and a hash of the bytes saved, so
 * the reference shows what was captured and when, and that it is unchanged. */
function evidenceName(url, bytes, ext, at) {
  const h = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return hostOf(url).replace(/[^a-z0-9.-]/gi, "_") + "-" + new Date(at || Date.now()).toISOString().slice(0, 10) + "-" + h + "." + ext;
}

// ---------------------------------------------------------------- robots.txt

/* Whether robots.txt lets `agent` fetch `path`. Longest matching rule wins,
 * Allow beating Disallow on a tie, per RFC 9309. A missing or unreadable
 * file allows everything, which is what the RFC says too. */
function robotsAllows(robotsTxt, agent, path) {
  const groups = [];
  let cur = null, lastWasAgent = false;
  for (const raw of String(robotsTxt || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === "user-agent") {
      if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (key === "allow" || key === "disallow")) cur.rules.push({ allow: key === "allow", path: val });
    }
  }
  const a = agent.toLowerCase();
  const mine = groups.filter((g) => g.agents.some((x) => x !== "*" && a.includes(x)));
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules);
  let best = null;
  for (const r of rules) {
    if (!r.path) continue;
    const re = new RegExp("^" + r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

module.exports = {
  toLines, pageText, pageTitle, pageRole, decodeCfEmail, deobfuscate, extract,
  findRefusal, roleMatch, brandRoles, rowsFromPage, toCsv, CSV_COLUMNS,
  evidenceName, robotsAllows, hostOf,
};
