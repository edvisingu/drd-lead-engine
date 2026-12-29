/* client/app/views/settings.js: the Settings screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ---------------------------------------------------------- SETTINGS
  VIEWS.settings = function () {
    return '<div class="page-head"><div><h2>Settings</h2><p>Sending posture, defaults and workspace controls.</p></div></div>' +
      '<div class="card pad" id="identity" tabindex="-1" style="margin-bottom:16px"><div class="loading"><div class="spin"></div>Loading sender identity</div></div>' +
      '<div class="split"><div class="stack">' +
        '<div class="card pad"><div class="label" style="margin-bottom:12px">Business profile</div>' +
          '<label class="field"><span>Website</span><input class="input" id="s_site" value="' + esc(brand().profile.website) + '"></label>' +
          '<label class="field"><span>Company</span><input class="input" id="s_co" value="' + esc(brand().profile.company) + '"></label>' +
          '<label class="field"><span>What you sell</span><textarea class="ta" id="s_prod" style="min-height:80px">' + esc(brand().profile.product) + "</textarea></label>" +
          '<button class="btn" id="s_save">Save profile</button></div>' +
        '<div class="card pad"><div class="label" style="margin-bottom:12px">Sending limits</div>' +
          '<label class="field"><span>Daily sends per mailbox</span><input class="input" id="s_limit" type="number" value="50"></label>' +
          '<label class="field"><span>Default tone</span><select class="select" id="s_tone">' +
            Object.keys(E.TONES).map((t) => '<option value="' + t + '">' + t[0].toUpperCase() + t.slice(1) + "</option>").join("") + "</select></label>" +
          '<label class="toggle" style="margin-top:6px"><input type="checkbox" checked><span class="tr"></span><span>Pause campaign automatically on bounce spike</span></label>' +
        "</div>" +
      "</div>" +
      '<div class="stack">' +
        '<div class="card pad"><div class="label" style="margin-bottom:10px">Workspace</div>' +
          '<div style="font-size:var(--t-fine);color:var(--muted);margin-bottom:12px">Reset restores the seeded demo workspace: campaigns, conversations, meetings and suppression return to their original state. Your searches are unaffected.</div>' +
          '<button class="btn danger" id="s_reset">Hold to reset demo workspace</button></div>' +
        '<div class="card pad"><div class="label" style="margin-bottom:10px">Data sources</div>' +
          '<div style="font-size:var(--t-fine);color:var(--muted);line-height:1.6">This build ships a seeded graph of <b style="color:var(--white)">' + num(D.companies.length) + " companies</b> and <b style=\"color:var(--white)\">" + num(D.people.length) + " contacts</b> so every module is demonstrable end to end. " +
          "The search, scoring, research and classification layers are real and provider-agnostic: point them at a licensed B2B data API and nothing above them changes.</div></div>" +
      "</div></div>";
  };
  /* Sender identity (CASL) as an inline-edit card (components.js), on the
   * existing GET/PATCH /v1/org. Each field saves on its own, validated and
   * audited by the server; the preview is the identity block every message's
   * footer carries. */
  async function mountIdentity() {
    const host = $("#identity");
    if (!host || !window.DRDUI) return;
    const fields = [
      { key: "legal_name", label: "Legal name", placeholder: "Dr. D Learning Inc.", hint: "The registered name of the business that sends." },
      { key: "mailing_address", label: "Mailing address", placeholder: "Street, city, province, postal code", hint: "A real address where mail is received." },
      { key: "contact_email", label: "Contact email", type: "email", placeholder: "hello@example.com", hint: "An email or a phone number is required." },
      { key: "contact_phone", label: "Contact phone", type: "tel", placeholder: "+1 416 555 0100" },
    ];
    const preview = (d) => {
      const lines = [d.legal_name, d.mailing_address, d.contact_email, d.contact_phone].filter(Boolean);
      const ok = d.legal_name && d.mailing_address && (d.contact_email || d.contact_phone);
      return '<div class="iecard-preview-h">' + (ok ? '<span class="pill good">COMPLETE</span>' : '<span class="pill bad">INCOMPLETE</span>') +
        "<span>How it appears in every email footer</span></div>" +
        '<pre class="iecard-footer">' + (lines.length ? esc(lines.join("\n")) : "Nothing set yet: sending stays blocked until it is.") + "</pre>";
    };
    const card = (data, disabled) => window.DRDUI.inlineEditCard(host, {
      title: "Sender identity", subtitle: "Required in every commercial message (CASL). Click a value to edit it.",
      fields, data, preview, disabled,
      onSave: async (key, value) => {
        try { return await WS.api("PATCH", "/v1/org", { [key]: value }); }
        catch (e) {
          const code = e.body && e.body.error;
          const plain = { contact_email_invalid: "That isn't a valid email address.", contact_phone_invalid: "A phone number needs digits." }[code];
          throw new Error(plain || (e.body && e.body.detail) || e.message);
        }
      },
    });
    host.classList.remove("pad");
    if (!WS.hasApi()) return card({}, "This browser-only demo has no server to save to. Run the app with npm run demo to edit the sender identity.");
    try { card(await WS.api("GET", "/v1/org")); }
    catch (e) { host.innerHTML = '<div class="login-err" role="alert" style="margin:16px">Could not load the sender identity: ' + esc(e.message) + "</div>"; }
  }
  WIRE.settings = function () {
    mountIdentity();
    $("#s_save").onclick = () => {
      brand().profile.website = $("#s_site").value; brand().profile.company = $("#s_co").value; brand().profile.product = $("#s_prod").value;
      save(); audit("profile.updated", brand().profile.company); localOnlyToast("Profile updated");
    };
    const rs = $("#s_reset");
    const doReset = () => { ws = WS.reset(); toast("Workspace reset to its seeded state"); go("overview"); };
    if (rs && window.DRDUI) window.DRDUI.holdButton(rs, {
      ms: 1100, hint: "Press and hold to reset the demo workspace to its seeded state.",
      onTap: () => toast("Press and hold to reset the demo workspace. Letting go early cancels."),
      onConfirm: doReset,
    });
    else if (rs) rs.onclick = () => { if (confirm("Reset the demo workspace to its seeded state?")) doReset(); };
  };

