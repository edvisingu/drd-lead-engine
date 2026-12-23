#!/usr/bin/env node
/* End-to-end over real HTTP: empty database -> import -> readiness -> arm.
 *
 *   node server/test/e2e.js
 *
 * server/test/stress.js exercises the modules directly; this exercises them through
 * the server, which is how the integration bugs show up. It caught one the unit
 * paths could not: the request handler short-circuited every path outside /v1/
 * to the static file server, so the public unsubscribe link in every outgoing
 * message 404'd. Nothing below the HTTP layer could have found that.
 */
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");
const os=require("os"),fs=require("fs"),nodePath=require("path");
const tmpDir=fs.mkdtempSync(nodePath.join(os.tmpdir(),"drd-e2e-"));
// QA-17: removed on every exit (pass, fail or crash), not only on success.
process.on("exit",()=>{ try{fs.rmSync(tmpDir,{recursive:true,force:true});}catch(e){} });
const path=nodePath.join(tmpDir,"e2e.db");
process.env.DRD_DB_PATH=path;
process.env.DRD_PUBLIC_URL="https://leads.example.invalid";
process.env.DRD_ADMIN_PASSWORD="e2e-test-password";
const {open,id}=require("../data/db.js");
// minimal real org, no demo data at all
const db=open(path);
db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,demo_data,legal_name,mailing_address,contact_email) VALUES ('org_root','EdVisingU','Growth',5000,0,1,?,0,0,?,?,?)")
  .run(Date.now(),"Example Org Inc.","1 Example Road, Toronto ON, Canada","owner@example.invalid");
db.prepare("INSERT INTO users (id,org_id,email,name,role,created_at) VALUES ('usr_root','org_root','a@b.c','Owner','owner',?)").run(Date.now());
const crypto=require("crypto");
const tok="drd_live_e2etoken";
db.prepare("INSERT INTO api_keys (id,org_id,name,token_hash,prefix,created_at,revoked) VALUES ('key_e2e','org_root','E2E',?,?,?,0)")
  .run(crypto.createHash("sha256").update(tok).digest("hex"),tok.slice(0,13),Date.now());
db.close();

const srv=require("../api/server.js").create();
srv.listen(0,"127.0.0.1",async()=>{
  const base="http://127.0.0.1:"+srv.address().port;
  const H={"content-type":"application/json","authorization":"Bearer "+tok};
  const call=async(m,p,b)=>{const r=await fetch(base+p,{method:m,headers:H,body:b?JSON.stringify(b):undefined});
    let j=null; try{j=await r.json()}catch(e){} return {status:r.status,body:j};};
  let n=0,f=0;
  const ok=(name,c,d)=>{if(c){n++;console.log("  PASS "+name)}else{f++;console.log("  FAIL "+name+(d?" -- "+d:""))}};

  console.log("\n1. Readiness on an empty live database");
  let r=await call("GET","/v1/readiness?skip_dns=1");
  ok("readiness returns 200",r.status===200,r.status);
  ok("cannot arm",r.body.canArm===false);
  ok("reports no real contacts",r.body.checks.some(c=>c.key==="has_real_contacts"&&c.status==="fail"));
  ok("reports no demo data present",r.body.checks.some(c=>c.key==="no_demo_data"&&c.status==="pass"));

  console.log("\n2. Import template is discoverable");
  r=await call("GET","/v1/import/template");
  ok("template returns columns",r.status===200&&Array.isArray(r.body.columns));
  ok("consent_basis is required",r.body.required.includes("consent_basis"));

  console.log("\n3. Import rejects a file with no provenance");
  r=await call("POST","/v1/import",{csv:"email,name,company\nx@y.example,X,Y\n",skip_mx:true});
  ok("rejected with 400",r.status===400,r.status);
  ok("names the missing columns",(r.body.missing||[]).includes("consent_basis"));

  console.log("\n4. Import a real file with provenance");
  const today=new Date().toISOString().slice(0,10);
  const csv=["email,name,company,consent_basis,consent_captured_at,consent_source,consent_evidence,role_relevance,anti_solicitation_checked",
    "ad@examplehigh.ca,Sample Director,Example High,implied_publication,"+today+",https://examplehigh.ca/staff,evidence/p.png,Athletics website pitch,yes",
    "bought@list.example,Bought Lead,ListVendor,purchased_list,"+today+",a data vendor,,,"].join("\n")+"\n";
  r=await call("POST","/v1/import",{csv,skip_mx:true,filename:"e2e.csv"});
  ok("import created",r.status===201,r.status+" "+JSON.stringify(r.body).slice(0,120));
  ok("1 accepted",r.body.accepted===1,"accepted="+r.body.accepted);
  ok("purchased-list row rejected",r.body.rejected===1&&!!r.body.rejectedByReason.consent_invalid,JSON.stringify(r.body.rejectedByReason));

  console.log("\n5. Readiness now reports contacts but still blocks");
  r=await call("GET","/v1/readiness?skip_dns=1");
  ok("has_real_contacts passes",r.body.checks.some(c=>c.key==="has_real_contacts"&&c.status==="pass"));
  ok("consent coverage passes",r.body.checks.some(c=>c.key==="consent_coverage"&&c.status==="pass"));
  ok("still cannot arm (no mailbox, no clearance)",r.body.canArm===false);

  console.log("\n6. Arming is refused, and says why");
  r=await call("POST","/v1/readiness/arm",{armed:true,skip_dns:true});
  ok("arm refused with 409",r.status===409,r.status);
  ok("lists the blocking checks",Array.isArray(r.body.checks)&&r.body.checks.length>0);

  console.log("\n7. Mailbox + clearance recorded");
  r=await call("POST","/v1/mailboxes",{address:"outreach@example.invalid",provider:"dryrun",status:"Active",daily_cap:20,min_gap_seconds:0,timezone:"America/Toronto"});
  ok("mailbox created",r.status===201,r.status);
  r=await call("POST","/v1/clearance",{subject:"Outbound activation",granted_by:"Counsel and CPA",note:"recorded by operator"});
  ok("clearance recorded",r.status===201,r.status);
  r=await call("GET","/v1/readiness?skip_dns=1");
  const blocking=r.body.checks.filter(c=>c.blocking&&c.status!=="pass").map(c=>c.key+"="+c.status);
  ok("only DNS verification still blocks",blocking.length===1&&blocking[0].startsWith("email_authentication"),blocking.join(","));

  console.log("\n8. Unsubscribe works unauthenticated and is org-wide");
  const db2=open(path);
  const ct=db2.prepare("SELECT id,email FROM contacts WHERE origin='import'").get();
  const sending=require("../sending/sending.js");
  const t=sending.unsubToken(db2,"org_root",ct.id); db2.close();

  // GET must only CONFIRM. Mail clients and security gateways fetch the links
  // in a message with no human involved, so acting on GET would unsubscribe
  // real prospects automatically.
  const u=await fetch(base+"/u/"+t,{method:"GET",headers:{accept:"text/html"}});
  const html=await u.text();
  ok("the confirm page returns 200",u.status===200,u.status);
  ok("returns HTML, not JSON",/text\/html/.test(u.headers.get("content-type")||""),u.headers.get("content-type"));
  ok("it names the address",html.includes(ct.email),html.slice(0,120));
  ok("it offers a single confirm button",/Unsubscribe me/.test(html));
  const mid=open(path);
  ok("GET wrote no suppression",mid.prepare("SELECT COUNT(*) n FROM suppressions WHERE value=?").get(ct.email).n===0);
  mid.close();

  // POST is the RFC 8058 one-click path and the form target.
  const post=await fetch(base+"/u/"+t,{method:"POST",headers:{accept:"text/html"}});
  const posted=await post.text();
  ok("POST returns 200",post.status===200,post.status);
  ok("it says the removal covers every brand",/all of our brands/.test(posted));
  const db3=open(path);
  ok("suppression written org-wide",db3.prepare("SELECT COUNT(*) n FROM suppressions WHERE value=? AND scope='Global'").get(ct.email).n===1);
  ok("consent revoked",db3.prepare("SELECT COUNT(*) n FROM consents WHERE contact_id=? AND revoked_at IS NOT NULL").get(ct.id).n===1);
  db3.close();
  const u2=await fetch(base+"/u/nonexistenttoken",{method:"GET",headers:{accept:"text/html"}});
  ok("unknown token 404s",u2.status===404,u2.status);

  console.log("\n9. Unauthenticated access to private routes is refused");
  const bad=await fetch(base+"/v1/readiness");
  ok("readiness requires auth (401, QA-16 F14)",bad.status===401,bad.status);

  console.log("\n10. Reply polling is scheduled for a Gmail mailbox, and callers cannot pick the credential");
  r=await call("POST","/v1/mailboxes",{address:"replies@example.invalid",provider:"gmail-draft",status:"Active",credential_env:"GMAIL_REFRESH_E2E",daily_cap:20,min_gap_seconds:0});
  ok("gmail mailbox created",r.status===201,r.status);
  const gmb=r.body&&r.body.id;
  const db4=open(path);
  const pj=db4.prepare("SELECT * FROM jobs WHERE kind='replies.poll' AND payload_json LIKE ?").all("%"+gmb+"%");
  db4.close();
  ok("creating it scheduled one recurring reply poll",pj.length===1&&pj[0].repeat_every_ms>=60000,JSON.stringify(pj.map(j=>j.repeat_every_ms)));
  r=await call("POST","/v1/replies/poll",{mailbox_id:gmb,credentialEnv:"PATH"});
  ok("a manual poll uses the mailbox's credential, not one named in the body",
    r.status===503&&/GMAIL_REFRESH_E2E/.test(r.body.message)&&!/PATH/.test(r.body.message),JSON.stringify(r.body));
  r=await call("POST","/v1/replies/poll",{credentialEnv:"PATH"});
  ok("a manual poll with no mailbox ignores a credential named in the body",
    r.status===503&&/GMAIL_REFRESH_TOKEN/.test(r.body.message)&&!/PATH/.test(r.body.message),JSON.stringify(r.body));

  console.log("\n11. Request size and job bounds");
  // The body declares 6 MB but only a few bytes are written: the cap refuses
  // on Content-Length before reading anything, so this is the same code path.
  // Pushing the full 6 MB from inside the server's own process lost the 413 on
  // Windows (the client is still writing when the server closes the socket, so
  // it reads nothing; docs/HANDOFF-windows-parity.md section 5, option 1).
  // Bytes that actually stream past the cap are covered in test:exposure.
  const declared=await new Promise((resolve)=>{
    const rq=require("http").request(base+"/v1/import",{method:"POST",
      headers:Object.assign({},H,{"content-length":String(6*1024*1024)})},(res)=>{res.resume();resolve(res.statusCode);});
    rq.on("error",()=>resolve(0));
    rq.setTimeout(5000,()=>{rq.destroy();resolve(-1);});
    rq.write("{\"csv\":\"");
  });
  ok("a body declaring 6 MB is refused with 413 before it is read",declared===413,declared);
  r=await call("POST","/v1/jobs",{kind:"replies.poll",repeat_every_ms:1});
  ok("a 1 ms repeating job is refused",r.status===400&&r.body.error==="invalid_repeat_every_ms",JSON.stringify(r.body));
  r=await call("POST","/v1/jobs",{kind:"replies.poll",max_attempts:100000});
  ok("an unbounded attempt count is refused",r.status===400&&r.body.error==="invalid_max_attempts",JSON.stringify(r.body));

  console.log("\n12. Mailbox and job inputs are validated at the boundary");
  r=await call("POST","/v1/mailboxes",{address:"x1@example.invalid",provider:"gmail-draft",credential_env:"DRD_SESSION_SECRET"});
  ok("credential_env naming a non-Gmail variable is refused",r.status===400&&r.body.error==="invalid_credential_env",JSON.stringify(r.body));
  r=await call("POST","/v1/mailboxes",{address:"x2@example.invalid",daily_cap:"abc"});
  ok("a non-numeric daily_cap is refused (it used to mean no cap)",r.status===400&&r.body.error==="invalid_daily_cap",JSON.stringify(r.body));
  r=await call("POST","/v1/mailboxes",{address:"x3@example.invalid",provider:"google"});
  ok("an unknown provider is refused",r.status===400&&r.body.error==="invalid_provider",JSON.stringify(r.body));
  r=await call("POST","/v1/jobs",{kind:"sequence.step",payload:{campaignId:"c",contactId:"x",step:1},idempotency_key:"manual-1"});
  ok("sequence.step cannot be enqueued by hand",r.status===400&&r.body.error==="internal_kind",JSON.stringify(r.body));

  console.log("\n13. A critical alert can be resolved by a person, with a reason (A3)");
  const dba=open(path);
  dba.prepare("INSERT INTO alerts (id,org_id,kind,severity,subject,detail,state,count,first_at,last_at) VALUES ('al_e2e','org_root','send_needs_review','critical','e2e','test alert','OPEN',1,?,?)").run(Date.now(),Date.now());
  dba.close();
  const crit=async()=>((await call("GET","/v1/readiness?skip_dns=1")).body.checks||[]).find(c=>c.key==="no_critical_alerts");
  ok("an open critical alert fails readiness",(await crit()).status==="fail");
  await call("POST","/v1/alerts/al_e2e/ack");
  ok("acknowledging it does not clear readiness (by design)",(await crit()).status==="fail");
  r=await call("POST","/v1/alerts/al_e2e/resolve",{});
  ok("resolving without a reason is refused",r.status===400&&r.body.error==="reason_required",JSON.stringify(r.body));
  r=await call("POST","/v1/alerts/al_e2e/resolve",{reason:"Checked the mailbox: delivered once."});
  ok("resolving with a reason works",r.status===200&&r.body.state==="RESOLVED",JSON.stringify(r.body));
  ok("readiness no longer counts it",(await crit()).status==="pass");
  const dbb=open(path);
  ok("the resolution is in the audit log with its reason",dbb.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='alert.resolved' AND detail LIKE '%delivered once%'").get().n===1);
  dbb.close();
  r=await call("POST","/v1/alerts/al_nope/resolve",{reason:"x"});
  ok("an unknown alert is 404",r.status===404,r.status);

  console.log("\n14. Resuming stopped leads is validated at the boundary");
  r=await call("POST","/v1/campaigns/cmp_nope/resume",{contact_ids:["x"],reason:"checked it"});
  ok("an unknown campaign is 404",r.status===404,r.status);
  const dbr=open(path);
  if(!dbr.prepare("SELECT 1 FROM projects WHERE id='prj_e2e'").get())
    dbr.prepare("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES ('prj_e2e','org_root','E2E',0,?)").run(Date.now());
  dbr.prepare("INSERT INTO campaigns (id,project_id,name,status,autopilot,budget,created_at) VALUES ('cmp_e2e_draft','prj_e2e','Draft one','Draft',0,0,?)").run(Date.now());
  dbr.close();
  const anyCamp={id:"cmp_e2e_draft"};
  if(anyCamp){
    r=await call("POST","/v1/campaigns/"+anyCamp.id+"/resume",{contact_ids:["x"]});
    ok("a resume without a reason is 400",r.status===400&&r.body.error==="reason_required",JSON.stringify(r.body));
    r=await call("POST","/v1/campaigns/"+anyCamp.id+"/resume",{contact_ids:"x",reason:"checked it"});
    ok("contact_ids must be a list",r.status===400&&r.body.error==="contact_ids_required",JSON.stringify(r.body));
    r=await call("POST","/v1/campaigns/"+anyCamp.id+"/resume",{contact_ids:["x"],reason:"checked it",prior_attempt:"maybe"});
    ok("prior_attempt must be delivered or not_delivered",r.status===400&&r.body.error==="invalid_prior_attempt",JSON.stringify(r.body));
    r=await call("POST","/v1/campaigns/"+anyCamp.id+"/resume",{contact_ids:["x"],reason:"checked it"});
    ok("a campaign that is not Active is 409",r.status===409&&r.body.error==="campaign_not_active",JSON.stringify(r.body));
  } else ok("found a non-Active campaign to test against",false);

  console.log("\n15. Campaign analytics count real sends, not drafts or counters");
  const dbc=open(path);
  dbc.prepare("UPDATE campaigns SET sent=99 WHERE id='cmp_e2e_draft'").run();   // a stale counter
  if(!dbc.prepare("SELECT 1 FROM contacts WHERE id='ct_e2e_counts'").get()){
    dbc.prepare("INSERT INTO companies (id,name,domain,origin) VALUES ('co_e2e_counts','Counts FC','counts.example','import')").run();
    dbc.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES ('ct_e2e_counts','co_e2e_counts','C','c@counts.example','import')").run();
  }
  [["SENT",1],["DRAFTED",2],["DRAFTED",3],["SKIPPED",4],["BOUNCED",5]].forEach(([st,stp])=>
    dbc.prepare("INSERT INTO sends (id,org_id,campaign_id,contact_id,step,state,dry_run,queued_at) VALUES (?,?,?,?,?,?,0,?)").run("sn_e2e_c"+stp,"org_root","cmp_e2e_draft","ct_e2e_counts",stp,st,Date.now()));
  dbc.close();
  r=await call("GET","/v1/campaigns/cmp_e2e_draft/analytics");
  ok("sent counts delivered mail (SENT and later-bounced), not the stale counter",r.body.data.sent===2,JSON.stringify(r.body.data));
  ok("drafts are reported separately",r.body.data.drafted===2,JSON.stringify(r.body.data));
  const lc=(await call("GET","/v1/campaigns")).body.data.find(c=>c.id==="cmp_e2e_draft");
  ok("the campaign list uses the same numbers",lc&&lc.sent===2&&lc.drafted===2,JSON.stringify(lc&&{sent:lc.sent,drafted:lc.drafted}));

  console.log("\n16. A missing id is a client error, never a 500");
  for (const pth of ["/v1/meetings","/v1/research","/v1/emails/generate","/v1/assets"]) {
    r=await call("POST",pth,{});
    ok("POST "+pth+" with no id answers 4xx, not 500",r.status>=400&&r.status<500,r.status+" "+JSON.stringify(r.body));
    r=await call("POST",pth,{contact_id:12345,company_id:{x:1}});
    ok("POST "+pth+" with a non-string id answers 4xx, not 500",r.status>=400&&r.status<500,r.status+" "+JSON.stringify(r.body));
  }

  console.log("\n"+"=".repeat(50));
  console.log(f===0?`ALL ${n} E2E CHECKS PASSED`:`${n} passed, ${f} FAILED`);
  finish(f===0?0:1, srv);
});
