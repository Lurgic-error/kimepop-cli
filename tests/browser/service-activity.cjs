const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomUUID, randomBytes } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { unzipSync } = require("fflate");
const jwt = require("jsonwebtoken");
const host = require("../../gui/server");
const {browserType} = require("./fixture-engine.cjs");
const confirmation = require("../fixtures/operation-confirmation.cjs");
const { integrations } = require("../fixtures/service-links.json");
const cli = require.resolve("../../bin/cli.js");

async function setup(t, runtime, restricted=false, paired=false) {
  const { architectureFor }=await import("../../gui/web/project-model.mjs");
  const { plan }=await import("../../gui/web/design.mjs");
  const field=(name,type,required=false)=>({name,type,required,array:false,arg:""});
  const d={version:1,name:"orders",database:"sqlite",nodeDatabase:"sqlite",runtime,enterprise:false,modules:[
    {name:"order",domain:"",statuses:[],fields:[field("code","string",true),field("count","integer")]},
    {name:"invoice",domain:"",statuses:[],service:"invoicing",fields:[field("reference","string",true),field("quantity","integer")]}
  ]};
  if (restricted) d.modules.push(
    {name:"permit",domain:"",statuses:["pending","approved"],fields:[field("title","string",true)],lockedViews:["endpoints"]},
    {name:"receipt",domain:"",statuses:[],fields:[field("title","string",true)],behavior:{bulk:false}},
  );
  let links=paired===true?integrations.map(l=>({...l,auditReceipts:true})):integrations;
  if(paired==="transition"){
    Object.assign(d.modules[0],{statuses:["open","held","released"],behavior:{
      initialStatus:"open",transitions:{open:["held"],held:["released"],released:[]}}});
    d.modules.push({...structuredClone(d.modules[1]),name:"reserve"});
    const a={...integrations[0],auditReceipts:true,trigger:"changeStatus",transition:["open","held"]};
    links=[a,{...a,id:"record-reserve",targetModule:"reserve",permission:"reserve:create",path:"/api/v1/reserves",topic:"orders.reserved"}];
  }
  d.architecture={...architectureFor(d),integrations:links};
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"kp-link-activity-")));
  const original=process.env;
  const signing=randomBytes(36).toString("hex");
  const evidence=process.env.KP_EVIDENCE;
  const axe=process.env.KP_AXE;
  const browser=await browserType.launch();
  process.env=Object.fromEntries(Object.entries(original).filter(([k])=>
    /^(HOME|PATH|USER|TMPDIR|GOMAXPROCS|GOCACHE|GOMODCACHE|GOPROXY|NODE_PATH|KIMEPOP_GO|KIMEPOP_NODE_CLI)$/.test(k)));
  Object.assign(process.env,{
    KIMEPOP_GUI_HOME:path.join(dir,"private"),DB_DRIVER:"sqlite",DATABASE_URL:path.join(dir,"fixture.db"),
    JWT_SECRET:signing,AUTH_MODE:"jwt",NODE_ENV:"test",APP_ENV:"test",LOG_LEVEL:"silent",
  });
  let server;
  t.after(async()=>{
    await browser.close();
    if(server)await new Promise(resolve=>server.close(resolve));
    process.env=original;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const root=path.join(dir,"orders");
  server=await host({port:0,chooseFolder:async()=>root});
  const origin="http://127.0.0.1:"+server.address().port;
  const post=async(url,body={},token="")=>{
    const res=await fetch(origin+url,{method:"POST",headers:{origin,connection:"close","content-type":"application/json","x-kimepop-session":token},body:JSON.stringify(body)});
    if(url==="/review"&&!res.ok)assert.fail("Source review failed · "+await res.text());
    assert.equal(res.status,200,url);
    return url==="/generate"?unzipSync(new Uint8Array(await res.arrayBuffer())):res.json();
  };
  const files=await post("/generate",plan(d));
  for(const [file,bytes] of Object.entries(files)){
    const dest=path.join(dir,file);
    assert.ok(dest.startsWith(root+path.sep));
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,bytes);
  }
  if(runtime==="node"){
    for(const service of paired?["orders","invoicing"]:["orders"]){
      const database=service==="orders"?process.env.DATABASE_URL:path.join(dir,"receiver.db");
      for(const args of [["create","base"],["apply"]])execFileSync(process.execPath,[cli,"migrate",...args],{
        cwd:path.join(root,"services",service),stdio:"pipe",env:{...process.env,DATABASE_URL:database},
      });
    }
  }
  const {session}=await post("/choose");
  const parent=await post("/project",{},session);
  const {session:child}=await post("/service",{revision:parent.revision,name:"orders"},session);
  let {revision}=await post("/project",{},child);
  const review=({revision,design},task="generate")=>post("/review",{revision,design,task},child);
  const apply=async({id,files})=>{
    assert.ok(files.length,"requires reviewed changes");
    const saved=await post("/apply",{id},child);
    assert.equal(saved.state,"saved");
    revision=saved.revision;
    assert.equal((await post("/apply/status",{id},child)).state,"saved");
    return saved;
  };
  const op=(action,extra={})=>post("/operations",{action,...extra,revision},child);
  const manage=async(action,operate=op)=>{
    const id=randomUUID();
    await operate(action,{id,confirmed:true});
    for(let i=0;i<1800;i++){
      const status=await operate("status");
      const job=status.runs.find(s=>s.id===id);
      if(job?.finished){
        assert.equal(job.status,"Passed",job.message);
        return status.server.origin;
      }
      await delay(100);
    }
    throw Error("Service startup timed out");
  };
  let target;
  if(paired){
    const {env,principal}=require("../../templates/core/service-links/contract");
    const {session:receiver}=await post("/service",{revision:parent.revision,name:"invoicing"},session);
    const version=(await post("/project",{},receiver)).revision;
    target=(action,extra={})=>post("/operations",{action,...extra,revision:version},receiver);
    // Each generated process gets its own file and signing key. Only the
    // sender receives the narrow service grant for this specific link.
    const receiverKey=randomBytes(36).toString("hex");
    process.env.DATABASE_URL=path.join(dir,"receiver.db");
    process.env.JWT_SECRET=receiverKey;
    const origin=await manage("start",target);
    process.env.DATABASE_URL=path.join(dir,"fixture.db");
    process.env.JWT_SECRET=signing;
    for(const link of links){
    const binding=env(link);
    process.env[binding+"_ORIGIN"]=origin;
    process.env[binding+"_TOKEN"]=jwt.sign({userId:principal(link),permissions:[link.permission]},receiverKey,{expiresIn:"10m"});
    }
  }
  const errors=[];
  const page=await browser.newPage({colorScheme:runtime==="go"?"dark":"light",viewport:{width:1440,height:875},reducedMotion:"reduce"});
  if(axe)await page.addInitScript({path:axe});
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  const snap=async name=>{if(evidence)await page.screenshot({path:path.join(evidence,runtime+"-"+name+".png")})};
  await page.goto(origin+"/?view=workspace&map=architecture#project="+session);
  const dialog=page.locator("dialog[open]").last();
  const click=async(name)=>dialog.getByRole("button",{name,exact:true}).press("Enter");
  const open=async()=>{
    await page.getByRole("button",{name:"Integrations",exact:true}).click();
    await dialog.getByRole("button",{name:"Activity for record-invoice",exact:true}).click();
  };
  const admin=data=>post("/admin",data,child);
  return {manage,page,op,target,open,dialog,click,snap,errors,signing,admin,root,read:()=>post("/project",{},child),review,apply};
}

for(const runtime of ["go","node"])test(runtime+" traces a committed request across two managed services without replay",async t=>{
  const {manage,page,op,target,open,dialog,click,snap,errors,signing}=await setup(t,runtime,false,true);
  let started=false,receiverRunning=true;
  try{
    const address=await manage("start");
    started=true;
    await open();
    await dialog.getByText("No failed deliveries to replay.",{exact:true}).waitFor();
    await dialog.getByText("No attempts yet",{exact:true}).waitFor();
    const token=jwt.sign({userId:"tester",permissions:["order:create"]},signing,{expiresIn:"5m"});
    const res=await fetch(address+"/api/v1/orders",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({code:"private-order-value"})});
    assert.equal(res.status,201);
    let source;
    for(let i=0;i<150;i++){
      source=await op("integrationStatus");
      if(source.integrations[0].dead||source.integrations[0].succeeded)break;
      await delay(100);
    }
    assert.equal(source.integrations[0].succeeded,1,"source reported HTTP "+source.integrations[0].lastStatus);
    const before=await target("integrationStatus");
    const span=before.traces[0];
    assert.equal(span.parentSpanId,source.traces[0].spanId);
    await click("Refresh activity");
    await dialog.getByText("Last delivery succeeded",{exact:true}).waitFor();
    await dialog.getByText("Recent attempts · 1",{exact:true}).click();
    // Keep the system clipboard untouched. Compare the browser's write with
    // the sender's actual attempt, including the permission-denied fallback.
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { async writeText(value) { window.__copiedTrace = value; } },
      });
    });
    await click("Copy trace ID");
    await page.getByText("Trace ID copied.", { exact: true }).waitFor();
    assert.ok(await page.evaluate((id) => !!id && window.__copiedTrace === id, source.traces[0].traceId));
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw new DOMException("Denied", "NotAllowedError"); };
    });
    await dialog.getByRole("button", { name: "Copy trace ID", exact: true }).click();
    await page.getByText("Copy the trace ID shown here.", { exact: true }).waitFor();
    assert.ok(await dialog.getByText(source.traces[0].traceId, { exact: true }).first().isVisible());
    const audit=dialog.getByRole("button",{name:"Audit",exact:true});
    await audit.press("Enter");
    await dialog.getByText("Confirmed",{exact:true}).waitFor();
    assert.equal(await audit.getAttribute("aria-pressed"),"true");
    assert.equal(await dialog.getByRole("button",{name:"Review replay"}).count(),0);
    await snap("audited");
    const trace=dialog.getByRole("button",{name:"Check receiver",exact:true});
    await trace.press("Enter");
    await dialog.getByText("Receiver confirmed",{exact:true}).waitFor();
    assert.ok((await dialog.innerText()).includes(span.spanId));
    assert.ok(!(await dialog.innerText()).toLowerCase().includes("private-order-value"));
    for(const width of [1440,768,320]){
      await page.setViewportSize({width,height:800});
      await page.evaluate(width=>document.documentElement.style.fontSize=width===320?"200%":"",width);
      await dialog.getByText("Receiver confirmed",{exact:true}).scrollIntoViewIfNeeded();
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.querySelector(".body").scrollWidth<=el.querySelector(".body").clientWidth+1));
      const geometry=await dialog.evaluate(el=>{
        const panel=el.querySelector(".receiver-result");
        const buttons=Array.from(el.querySelectorAll(".trace-actions button"));
        return {readable:panel.clientWidth>=Math.min(el.clientWidth*.70,320),
          heights:new Set(buttons.map(b=>getComputedStyle(b).height)).size};
      });
      assert.deepEqual(geometry,{readable:true,heights:1},"Readable result and matching actions at "+width);
      await snap("paired-"+width);
    }
    assert.deepEqual(await target("integrationStatus"),before);
    const overview=dialog.getByRole("button",{name:"Trace deliveries",exact:true});
    assert.equal(await overview.count(),1);
    const journey=page.getByRole("dialog",{name:"Delivery trace",exact:true});
    await overview.press("Enter");
    await journey.getByText("1 of 1 attempts confirmed",{exact:true}).waitFor();
    assert.ok((await journey.innerText()).includes(span.spanId));
    assert.ok(!(await journey.innerText()).includes("private-order-value"));
    for(const width of [1440,768,320]){
      await page.setViewportSize({width,height:800});
      await page.evaluate(width=>document.documentElement.style.fontSize=width===320?"200%":"",width);
      await journey.getByText(span.spanId,{exact:true}).scrollIntoViewIfNeeded();
      assert.ok(await journey.evaluate(el=>[el,...el.querySelectorAll(".body,.link-row,.link-value,button")].every(n=>n.scrollWidth<=n.clientWidth+1)));
      await snap("trace-summary-"+width);
    }
    await page.keyboard.press("Escape");
    await journey.waitFor({state:"detached"});
    assert.ok(await overview.evaluate(el=>el===document.activeElement));
    assert.deepEqual(await target("integrationStatus"),before);
    const responses=[];
    page.on("response",res=>{
      const route=new URL(res.url()).pathname;
      if(["/operations","/project","/service"].includes(route))responses.push([route,res.status()]);
    });
    await click("Check services");
    await dialog.getByText("Both monitors responded",{exact:true}).waitFor().catch(async error=>{
      await snap("monitors-error");
      t.diagnostic(JSON.stringify({responses,errors:errors.length,labels:await dialog.getByRole("status").locator("strong").allTextContents()}));
      throw error;
    });
    await dialog.getByText("0% (0 of 1)",{exact:true}).waitFor();
    await dialog.getByText("Both monitors responded",{exact:true}).scrollIntoViewIfNeeded();
    assert.equal(await dialog.getByText("Database ready",{exact:true}).count(),2);
    await snap("monitors");
    await click("Watch services");
    await dialog.getByText("Ready on 2 of 2 checks",{exact:true}).first().waitFor({timeout:30000});
    await dialog.getByText("Ready on 3 of 3 checks",{exact:true}).first().waitFor({timeout:45000});
    await click("Stop watching");
    await dialog.getByRole("button",{name:"Watch services",exact:true}).waitFor();
    assert.equal(await dialog.getByText("Ready on 3 of 3 checks",{exact:true}).count(),2);
    await snap("availability");
    // Simulate a receiver from before parent spans were recorded. A matching
    // trace alone cannot acknowledge a particular retry.
    await page.route("**/operations",async route=>{
      assert.equal(route.request().postDataJSON().action,"integrationStatus");
      const response=await route.fetch();
      const json=await response.json();
      assert.equal(json.service,"invoicing");
      delete json.traces[0].parentSpanId;
      await route.fulfill({response,json});
    },{times:1});
    await trace.click();
    await dialog.getByText("Receipt unconfirmed",{exact:true}).waitFor();
    assert.equal(await dialog.getByText("Receiver confirmed",{exact:true}).count(),0);
    await trace.press("Enter");
    await dialog.getByText("Receiver confirmed",{exact:true}).waitFor();
    await manage("stop",target);
    receiverRunning=false;
    await overview.click();
    await journey.getByText("Receiver unavailable",{exact:true}).waitFor();
    assert.ok(!(await journey.innerText()).includes(span.spanId));
    await page.keyboard.press("Escape");
    await journey.waitFor({state:"detached"});
    await trace.click();
    await dialog.getByText("Receiver unavailable",{exact:true}).waitFor();
    assert.equal(await dialog.getByText("Receiver confirmed",{exact:true}).count(),0);
    await click("Check services");
    await dialog.getByText("Receiver did not respond",{exact:true}).waitFor();
    assert.equal(await dialog.getByText("Database ready",{exact:true}).count(),1);
    assert.equal(await dialog.getByText("Readiness unknown",{exact:true}).count(),1);
    assert.equal(await dialog.getByText("Ready on 3 of 4 checks",{exact:true}).count(),1);
    assert.equal(await dialog.getByText("Both monitors responded",{exact:true}).count(),0);
    assert.equal((await op("integrationStatus")).integrations[0].sent,1);
    await page.keyboard.press("Escape");
    assert.ok(await dialog.getByRole("button",{name:"Activity for record-invoice",exact:true}).evaluate(el=>el===document.activeElement));
    assert.deepEqual(errors,[]);
  }finally{
    if(started)await manage("stop");
    if(receiverRunning)await manage("stop",target);
  }
});

for(const runtime of ["go","node"])test(runtime+" pages a real managed delivery queue and never offers pending replay",async t=>{
  const {manage,page,op,dialog,click,snap,errors,signing,root}=await setup(t,runtime);
  const { DatabaseSync }=require("node:sqlite");
  const address=await manage("start");
  try{
    // Establish real same-document history before opening the filtered link.
    const nav=name=>page.getByRole("button",{name,exact:true}).first();
    await nav("Impact").click();
    await nav("Architecture").click();
    await nav("Integrations").click();
    const filtered=page.getByRole("searchbox",{name:"Search integrations"});
    await filtered.fill("record-invoice");
    const trigger=nav("Activity for record-invoice");
    await trigger.press("Enter");
    await dialog.getByText("No failed deliveries to replay.",{exact:true}).waitFor();
    const token=jwt.sign({userId:"tester",permissions:["order:create"]},signing,{expiresIn:"5m"});
    const res=await fetch(address+"/api/v1/orders",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({code:"never-export"})});
    assert.equal(res.status,201);
    let failure;
    for(let i=0;i<80&&!failure;i++){
      failure=(await op("integrationStatus")).deadLetters[0];
      if(!failure)await delay(100);
    }
    assert.ok(failure);
    // Seed an isolated backlog from the real worker's matching delivery.
    // A future eligibility time keeps pending messages away from the worker.
    const db=new DatabaseSync(path.join(root,"../fixture.db"));
    const go=runtime==="go";
    const table=go?"kp_records":"kp_documents";
    const field=go?"data":"payload", bucket=go?"module":"collection";
    const ids=[failure.deliveryId];
    const key=i=>i.toString(16).padStart(64,"0");
    try{
      db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
      const first=name=>JSON.parse(db.prepare("SELECT "+field+" AS raw FROM "+table+" WHERE "+bucket+"=? LIMIT 1").get(name).raw);
      const seed=first("_kp_link_dead"), metrics=first("_kp_link_metrics");
      const insert=db.prepare(go?"INSERT INTO kp_records VALUES (?,?,1,?)":"INSERT INTO kp_documents VALUES (?,?,?)");
      for(let i=1;i<=66;i++){
        ids.push(key(i));
        insert.run("_kp_link_dead",key(i),JSON.stringify({...seed,id:key(i)}));
      }
      insert.run("_kp_link_outbox",key(99),JSON.stringify({...seed,id:key(99),failedAt:undefined,
        next:Date.now()+3600000,lastStatus:503,lease:"",cycleStart:0,attempts:1}));
      metrics[go?"Dead":"dead"]=67;
      metrics[go?"Pending":"pending"]=1;
      db.prepare("UPDATE "+table+" SET "+field+"=? WHERE "+bucket+"=?").run(JSON.stringify(metrics),"_kp_link_metrics");
      db.exec("COMMIT");
    }finally{db.close()}
    ids.sort();
    const summary=await op("integrationStatus");
    assert.equal(summary.deadLetters.length,64);
    await click("Refresh activity");
    await dialog.getByText("67",{exact:true}).first().waitFor();
    const selector=name=>dialog.getByRole("button",{name,exact:true}).first();
    if(!await selector("Pending").count())await snap("delivery-before");
    assert.equal(await selector("Pending").count(),1,"A separate pending view is available");
    const rows=dialog.locator(".delivery-row");
    const current=()=>rows.evaluateAll(nodes=>nodes.map(node=>node.dataset.delivery));
    await rows.first().waitFor();
    assert.deepEqual(await current(),ids.slice(0,32));
    await selector("Next page").click();
    await dialog.getByText(ids[32],{exact:true}).first().waitFor();
    assert.deepEqual(await current(),ids.slice(32,64));
    await selector("Next page").press("Enter");
    await dialog.getByText(ids[64],{exact:true}).first().waitFor();
    assert.deepEqual(await current(),ids.slice(64));
    assert.equal(await dialog.getByRole("button",{name:"Review replay",exact:true}).count(),3);
    assert.ok(await rows.first().evaluate(el=>el.getBoundingClientRect().bottom<=el.closest(".body").getBoundingClientRect().bottom),
      "Changing pages brings the first result into view");
    await snap("delivery-failed");
    await selector("Previous page").press("Enter");
    await dialog.getByText(ids[32],{exact:true}).first().waitFor();
    assert.deepEqual(await current(),ids.slice(32,64));
    await selector("Pending").press("Enter");
    await dialog.getByText(key(99),{exact:true}).first().waitFor();
    assert.deepEqual(await current(),[key(99)]);
    assert.equal(await selector("Pending").getAttribute("aria-pressed"),"true");
    assert.equal(await selector("Review replay").count(),0);
    assert.match(await dialog.innerText(),/HTTP 503/);
    assert.doesNotMatch(await dialog.innerText(),/never-export|Bearer /i);
    const accessibility=async()=>{
      const issues=await dialog.evaluate(async el=>{
        if(!window.axe)return [];
        const result=await window.axe.run(el,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}});
        return result.violations.map(v=>v.id);
      });
      assert.deepEqual(issues,[]);
    };
    await accessibility();
    await selector("Copy delivery ID").scrollIntoViewIfNeeded();
    await snap("delivery-pending");
    // Exercise the requested clipboard value without writing the user's clipboard.
    await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async writeText(value){window.copiedDelivery=value}
    }}));
    await selector("Copy delivery ID").click();
    assert.equal(await page.evaluate(()=>window.copiedDelivery),key(99));
    for(const width of [768,320]){
      await page.setViewportSize({width,height:750});
      await page.emulateMedia({colorScheme:"dark",forcedColors:width===768?"active":"none"});
      await page.evaluate(size=>document.documentElement.style.fontSize=size,width===320?"200%":"100%");
      await selector(width===320?"Delivery queue · Pending":"Pending").scrollIntoViewIfNeeded();
      await snap("delivery-"+width);
      assert.ok(await dialog.evaluate(el=>[el,...el.querySelectorAll(".body,.link-group,.delivery-row,button")].every(n=>n.scrollWidth<=n.clientWidth+1)));
      assert.ok(await dialog.evaluate(el=>{
        const buttons=[...el.querySelectorAll(".delivery-choices button")].map(node=>node.getBoundingClientRect());
        if(innerWidth<=480)return buttons.length===3&&buttons.filter(b=>b.width>0).length===1;
        return buttons.length===2&&buttons[0].height===buttons[1].height&&buttons[0].right===buttons[1].left;
      }));
      if(width===320)await accessibility();
    }
    // Delay only the response to the read. Switching queues must invalidate
    // this result even if the source supplied a valid page with replay IDs.
    let release,seen;
    const pending=new Promise(done=>{release=done});
    const reading=new Promise(done=>{seen=done});
    let denied=false;
    await page.route("**/operations",async route=>{
      const body=route.request().postDataJSON();
      if(body.action!=="integrationDeliveries"||body.queue!=="failed")return route.continue();
      if(denied)return route.fulfill({status:403,json:{error:"private-diagnostic"}});
      const response=await route.fetch();
      seen();
      await pending;
      await route.fulfill({response});
    });
    const selectQueue = async name=>{
      await dialog.locator(".delivery-choices .choice-select").press("Enter");
      await page.getByRole("option",{name,exact:true}).click();
      await selector("Delivery queue · "+name).waitFor();
    };
    await selectQueue("Failed");
    await reading;
    await selectQueue("Pending");
    await dialog.getByText(key(99),{exact:true}).first().waitFor();
    const released=page.waitForResponse(r=>r.url().endsWith("/operations")&&r.request().postDataJSON()?.queue==="failed");
    release();
    await released;
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.deepEqual(await current(),[key(99)]);
    assert.equal(await selector("Review replay").count(),0);
    denied=true;
    await selectQueue("Failed");
    await dialog.getByText(/This queue could not be confirmed/).waitFor();
    assert.doesNotMatch(await dialog.innerText(),/private-diagnostic/);
    assert.equal(await selector("Review replay").count(),0);
    await page.unroute("**/operations");
    await click("Refresh activity");
    await dialog.getByText(ids[0],{exact:true}).first().waitFor();
    // Repeat queue traversal at 320 CSS pixels with 200% text. The order
    // spans all pages and Previous restores the same first 32 records.
    await selector("Next page").press("Enter");
    await dialog.getByText(ids[32],{exact:true}).first().waitFor();
    assert.deepEqual(await current(),ids.slice(32,64));
    await selector("Previous page").press("Enter");
    await dialog.getByText(ids[0],{exact:true}).first().waitFor();
    assert.deepEqual(await current(),ids.slice(0,32));
    assert.ok(await dialog.evaluate(el=>document.activeElement?.matches('[role="status"]')&&el.contains(document.activeElement)));
    await selectQueue("Pending");
    await dialog.getByText(key(99),{exact:true}).first().waitFor();
    const same=await page.evaluate(async()=>{
      const url=location.href, focused=document.activeElement;
      const visited=new Promise(resolve=>{
        const listener=()=>resolve(true);
        window.navigation?.addEventListener("navigate",listener,{once:true});
        window.addEventListener("popstate",listener,{once:true});
        setTimeout(()=>resolve(false),1000);
      });
      history.back();
      const traversed=await visited;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return traversed&&url===location.href&&document.activeElement===focused&&focused?.getAttribute("aria-label")==="Delivery queue · Pending";
    });
    assert.ok(same,"Browser Back keeps the selected queue and keyboard focus while a drawer is open");
    assert.deepEqual(await current(),[key(99)]);
    await snap("delivery-back");
    await page.keyboard.press("Escape");
    await filtered.waitFor();
    assert.equal(await filtered.inputValue(),"record-invoice");
    const restored=await trigger.evaluate(async el=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const rect=el.getBoundingClientRect();
      const style=getComputedStyle(el);
      const inset=Math.max(0,parseFloat(style.outlineWidth)+parseFloat(style.outlineOffset));
      return {focus:document.activeElement===el,visible:rect.top>=0&&rect.bottom<=innerHeight,
        outline:rect.top-inset>=0&&rect.bottom+inset<=innerHeight};
    });
    await snap(!restored.visible?"delivery-return-before":restored.outline?"delivery-return":"delivery-return-edge");
    assert.deepEqual(restored,{focus:true,visible:true,outline:true},"Escape returns to the visible trigger in the filtered integration list");
    await trigger.press("Enter");
    await dialog.getByText(ids[0],{exact:true}).first().waitFor();
    // A service built before queue paging serves only the bounded summary.
    await page.route("**/operations",async route=>{
      if(route.request().postDataJSON().action!=="integrationStatus")return route.continue();
      const response=await route.fetch(),json=await response.json();
      delete json.deliveryPageSize;
      await route.fulfill({response,json});
    });
    await click("Refresh activity");
    await dialog.getByText(/Upgrade and restart the source service/).waitFor();
    assert.equal(await dialog.locator(".delivery-choices").count(),0);
    assert.equal(await dialog.getByRole("button",{name:"Review replay",exact:true}).count(),64);
    const replay = dialog.getByRole("button", { name: "Review replay", exact: true }).nth(1);
    await replay.press("Enter");
    const confirmation = page.getByRole("dialog", { name: "Replay 1 failed delivery?", exact: true });
    await confirmation.getByText(summary.deadLetters[1].deliveryId, { exact: true }).waitFor();
    await confirmation.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
    await confirmation.waitFor({ state: "hidden" });
    assert.ok(await replay.evaluate((b) => b === document.activeElement));
    await page.unroute("**/operations");
    await page.keyboard.press("Escape");
    assert.equal((await op("integrationStatus")).integrations[0].dead,67);
    assert.deepEqual(errors,[]);
  }finally{await manage("stop")}
});
for(const runtime of ["go","node"])test(runtime+" source review disables ordinary bulk writes and keeps a closed sibling closed",async t=>{
  const {review,apply,read,manage,signing,root}=await setup(t,runtime,true);
  const project=path.join(root,"services","orders");
  const authored=path.join(project,"authored-policy.txt");
  fs.writeFileSync(authored,"retain local policy\n",{flag:"wx"});
  const current=await read();
  const target=current.design.modules.find(m=>m.name==="order");
  assert.notEqual(target.behavior?.bulk,false);
  target.behavior={...target.behavior,bulk:false};
  const preview=await review(current);
  await apply(preview);
  const saved=await read();
  const rule=name=>saved.design.modules.find(m=>m.name===name).behavior;
  assert.equal(rule("order").bulk,false);
  assert.equal(rule("receipt").bulk,false);
  assert.deepEqual(rule("permit").actions,[]);
  assert.equal(rule("permit").bulk,false);
  assert.equal((await review(saved)).files.length,0);
  assert.equal(fs.readFileSync(authored,"utf8"),"retain local policy\n");
  const address=await manage("start");
  try{
    const response=await fetch(address+"/openapi.json");
    assert.equal(response.status,200);
    const routes=Object.keys((await response.json()).paths);
    assert.ok(routes.some(r=>r.endsWith("/orders")));
    assert.deepEqual(routes.filter(r=>/\/permits(?:\/|$)|\/(receipts|orders)\/bulk/.test(r)),[]);
    const token=jwt.sign({userId:"test-editor",permissions:["order:create","order:read"]},signing,{expiresIn:"5m"});
    const headers={authorization:"Bearer "+token,"content-type":"application/json"};
    const url=address+"/api/v1/orders";
    const bulk=await fetch(url+"/bulk",{method:"POST",headers,body:JSON.stringify([{code:"blocked"}])});
    assert.equal(bulk.status,runtime==="go"?405:404);
    const single=await fetch(url,{method:"POST",headers,body:JSON.stringify({code:"allowed",count:1})});
    assert.equal(single.status,201);
    const list=await fetch(url,{headers});
    assert.equal(list.status,200);
    const body=await list.text();
    assert.match(body,/allowed/);
    assert.doesNotMatch(body,/blocked/);
  }finally{await manage("stop")}
});
for(const runtime of ["go","node"])test(runtime+" a closed source projection cannot acquire generic endpoints on a fresh build",async t=>{
  const {manage,signing,read}=await setup(t,runtime,true);
  const current=await read();
  const permit=current.design.modules.find(m=>m.name==="permit");
  assert.deepEqual(permit.behavior.actions,[]);
  assert.equal(permit.behavior.bulk,false);
  assert.ok(permit.lockedViews.includes("endpoints"));
  const address=await manage("start");
  try {
    const response=await fetch(address+"/openapi.json");
    assert.equal(response.status,200);
    const routes=Object.keys((await response.json()).paths);
    assert.ok(routes.some(r=>r.endsWith("/receipts")));
    assert.deepEqual(routes.filter(r=>/\/permits(?:\/|$)|\/receipts\/bulk/.test(r)),[]);
    const token=jwt.sign({userId:"test-reader",permissions:["permit:read","permit:create","permit:changeStatus","receipt:read","receipt:create"]},signing,{expiresIn:"5m"});
    async function request(method,path,body){
      return (await fetch(address+"/api/v1/"+path,{method,headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:body&&JSON.stringify(body)})).status;
    }
    assert.equal(await request("GET","permits"),404);
    assert.equal(await request("POST","permits",{title:"denied"}),404);
    // Go's GET /receipts/{id} matches the path, but has no POST method.
    assert.equal(await request("POST","receipts/bulk",[{title:"denied"}]),runtime==="go"?405:404);
    assert.equal(await request("POST","receipts",{title:"accepted"}),201);
    assert.equal(await request("GET","receipts"),200);
  } finally {await manage("stop")}
});
// The sender runs locally with its target unconfigured. Let its real
// outbox exhaust delivery attempts before selecting one failed message.
async function failedInvoice(address, signing, op) {
  const token = jwt.sign({ userId: "tester", permissions: ["order:create"] }, signing, { expiresIn: "5m" });
  const res = await fetch(address + "/api/v1/orders", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ code: "never-export" }),
  });
  assert.equal(res.status, 201);
  for (let i = 0; i < 80; i++) {
    const status = await op("integrationStatus");
    if (status.deadLetters.length) {
      assert.equal(status.service, "orders");
      assert.equal(status.deadLetters.length, 1);
      const [dead] = status.deadLetters;
      assert.equal(dead.id, "record-invoice");
      return dead;
    }
    await delay(100);
  }
  assert.fail("The order did not reach the failed delivery queue");
}

for (const runtime of ["go", "node"]) {
  test(runtime + " direct operation response queues only the reviewed delivery", async (t) => {
    const { manage, page, op, open, dialog, click, snap, errors, signing, read } = await setup(t, runtime);
    const address = await manage("start");
    try {
      const dead = await failedInvoice(address, signing, op);
      const { revision } = await read();
      const request = confirmation(page, "redriveIntegration", revision);
      await open();
      await dialog.getByText(dead.deliveryId, { exact: true }).first().waitFor();
      await click("Review replay");
      await dialog.getByText(dead.deliveryId, { exact: true }).waitFor();
      assert.match(await dialog.innerText(), /Requeue 1 message from orders for invoicing/);
      const { sent, result } = await request.accept(() => click("Queue 1 delivery"));
      assert.equal(sent.linkId, dead.id);
      assert.equal(sent.deliveryId, dead.deliveryId);
      assert.equal(sent.attempts, dead.attempts);
      assert.equal(result.status, "queued");
      assert.equal(result.requestId, sent.id);
      assert.equal(result.id, dead.id);
      assert.equal(result.deliveryId, dead.deliveryId);
      assert.equal(result.attempts, dead.attempts);
      await dialog.getByText("Replay queued", { exact: true }).waitFor();
      await dialog.getByText(/Delivery is still unconfirmed/).waitFor();
      await snap("direct-replay");
      await page.reload();
      await open();
      // Refresh is mounted before the activity and selected queue have loaded.
      // Let that read complete before issuing a second request to the same console.
      await dialog.getByRole("status").filter({ hasText: /^Page 1 · \d+ deliver(?:y|ies) · Read / }).waitFor();
      assert.deepEqual(await op("integrationReceipt", { id: sent.id }), result);
      assert.equal((await read()).revision, revision);
      request.once();
      assert.deepEqual(errors, []);
    } finally {
      await manage("stop");
    }
  });
}

for(const runtime of ["go","node"])test(runtime+" activity shows verified attempts and recovers one queued delivery after a lost response",async t=>{
  const {manage,page,op,open,dialog,click,snap,errors,signing}=await setup(t,runtime);
  await open();
  await dialog.getByRole("alert").filter({hasText:/running service|managed|start/i}).first().waitFor();
  assert.equal(await dialog.getByText("0 attempts").count(),0);
  const address=await manage("start");
  try{
    await click("Refresh activity");
    await dialog.getByText("No failed deliveries to replay.",{exact:true}).waitFor();
    const dead=await failedInvoice(address,signing,op);
    await click("Refresh activity");
    await dialog.getByText(dead.deliveryId,{exact:true}).first().waitFor();
    assert.doesNotMatch(await dialog.innerText(),/never-export|Bearer /);
    await snap("activity");
    await dialog.locator("summary").click();
    await dialog.getByText("Trace ID",{exact:true}).first().waitFor();
    await snap("traces");
    await dialog.locator("summary").press("Enter");
    await click("Review replay");
    await dialog.getByText(dead.deliveryId,{exact:true}).first().waitFor();
    await snap("confirm");
    await page.keyboard.press("Escape");
    assert.ok((await op("integrationStatus")).deadLetters.some(d=>d.deliveryId===dead.deliveryId));
    const sends=[];
    await page.route("**/operations",async route=>{
      const payload=route.request().postDataJSON();
      if(payload.action!=="redriveIntegration")return route.continue();
      sends.push(payload.id);
      const res=await route.fetch();
      assert.equal(res.status(),200);
      return route.abort();
    });
    await click("Review replay");
    await click("Queue 1 delivery");
    await dialog.getByText("Outcome unknown",{exact:true}).waitFor();
    assert.equal(await dialog.getByRole("button",{name:"Review replay"}).count(),0);
    await snap("unknown");
    await page.reload();
    await open();
    await click("Check status");
    await dialog.getByText("Replay queued",{exact:true}).waitFor();
    assert.equal(sends.length,1);
    assert.equal((await op("integrationReceipt",{id:sends[0]})).deliveryId,dead.deliveryId);
    await snap("receipt");
    await page.setViewportSize({width:320,height:620});
    await page.evaluate(()=>document.documentElement.style.setProperty("font-size","200%","important"));
    assert.ok(await dialog.evaluate(el=>[el,...el.querySelectorAll(".body,.link-group")].every(n=>n.scrollWidth<=n.clientWidth+1)));
    await snap("narrow");
    assert.deepEqual(errors,[]);
  }finally{await manage("stop")}
});

for(const runtime of ["go","node"])test(runtime+" owner-linked requirement persists and matches a real API Studio check in one source workspace",async t=>{
 const {page,manage,dialog,click,snap,admin,root,errors}=await setup(t,runtime);
 await manage("start");
 try{
   const info=await admin({action:"describe"});
   const {revision,archiveScope}=info;
   const studio=(operation,fields={})=>admin({action:"studio",operation,revision,archiveScope,...fields});
   const collection="Access";
   const initial=await studio("library");
   const saved=await studio("save",{id:randomUUID(),confirmed:true,version:initial.version,request:{
      collection,name:"No sign-in",route:"GET /api/v1/orders",profile:"anonymous",expect:{kind:"denied",status:401}
   }});
   const done=await studio("run",{id:randomUUID(),confirmed:true,collection,version:saved.version});
   assert.equal(done.history[0].results[0].passed,true);
   const testID=done.requests[0].id, runID=done.history[0].id;
   const b=name=>page.getByRole("button",{name,exact:true}).first();
   const choose=async(name,value)=>{
     await dialog.getByRole("button",{name:new RegExp("^"+name+" ·")}).first().press("Enter");
     await page.getByRole("option",{name:value,exact:true}).first().press("Enter");
   };
   await b("Project catalogue").click();
   await b("Requirements").click();
   await b("Add requirement").click();
   await dialog.getByLabel("Requirement ID").fill("ORD-01");
   await dialog.getByLabel("Acceptance criteria").fill("Only authorized members can read orders.");
   await choose("Service","orders");await choose("Module","order");
   await click("Load API tests");
   await page.waitForFunction(()=>{const d=document.querySelector("dialog[open]");return d?.querySelector('[aria-label^="API Studio test ·"]')||d?.querySelector('[role=status]')?.textContent&&!d.querySelector('[role=status]').textContent.startsWith("Loading")||d?.innerText.includes("No saved GET")});
   if(!await dialog.locator('[aria-label^="API Studio test ·"]').count()){
      await snap("test-selection-error");
      assert.fail((await dialog.locator("[role=status]").first().textContent({timeout:1000}).catch(()=>"No saved GET checks")).slice(0,180));
   }
   await choose("API Studio test","Access / No sign-in");
   await snap("requirement-link");
   await click("Save requirement");
   await b("Review architecture").click();
   await dialog.getByText(/Add requirement.*ORD-01/).waitFor({timeout:30000});
   const file=path.join(root,"project.kimepop.json");
   const read=()=>JSON.parse(fs.readFileSync(file)).requirements;
   assert.equal(read().length,0);
   await snap("requirement-review");
   await click("Save architecture");
   await dialog.getByText("Workspace updated.",{exact:true}).waitFor({timeout:60000});
   await click("Done");
   assert.equal(read()[0].test,testID);
   assert.equal(read()[0].operation,"GET /api/v1/orders");
   assert.equal(read()[0].service,"orders");
   assert.ok(!fs.readFileSync(file,"utf8").includes(runID));
   await page.reload();
   if(!new URL(page.url()).searchParams.has("map"))await b("Service architecture").click();
   if(!new URL(page.url()).searchParams.has("catalogue"))await b("Project catalogue").click();
   await b("Documentation").click();
   await b("Prepare report").click();
   await page.getByText("Partially met",{exact:true}).first().waitFor();
   await page.getByText("Test evidence",{exact:true}).click();
   await page.getByText(runID,{exact:true}).first().waitFor();
   await snap("requirement-result");
   const download=page.waitForEvent("download");
   await b("Download JSON").click();
   const bytes=fs.readFileSync(await (await download).path(),"utf8");
   const report=JSON.parse(bytes);
   assert.equal(report.counts.observations,1);
   const row=report.rows[0];
   assert.equal(row.test,testID);assert.equal(row.runId,runID);
   assert.equal(row.source,revision);assert.equal(row.assertion,"Met");
   assert.equal(row.verdict,"Partially met");assert.equal(row.status,401);
   assert.doesNotMatch(bytes,/session=|JWT_SECRET|Bearer |"archiveScope"|"token"|"params"/);
   assert.equal((await studio("library")).history.length,1);
   await studio("remove",{id:randomUUID(),confirmed:true,version:done.version,requestId:testID});
   await b("Prepare report").click();
   await page.getByText("Report unavailable",{exact:true}).waitFor();
   assert.equal(await b("Download JSON").count(),0);
   await snap("requirement-stale");
   assert.deepEqual(errors,[]);
 }finally{await manage("stop")}
});

for(const runtime of ["go","node"])test(runtime+" traffic map reads the managed sender and never infers success from source",async t=>{
 const {page,op,manage,snap,signing,errors}=await setup(t,runtime);
 const chooser=page.getByRole("button",{name:/^Map view ·/});
 await page.locator(".architecture-stage").waitFor();
 assert.equal(await chooser.count(),1);
 await chooser.press("Enter");
 await page.getByRole("option",{name:"Observed traffic",exact:true}).press("Enter");
 const pane=page.locator(".arch-traffic");
 const refresh=()=>pane.getByRole("button",{name:"Refresh traffic"}).press("Enter");
 await refresh();
 await pane.getByText(/Unavailable/).first().waitFor();
 assert.equal(await page.locator(".arch-links path").count(),0);
 const address=await manage("start");
 try{
    await refresh();
    await pane.getByText("0 attempts",{exact:true}).waitFor();
    const unused=pane.getByText("No recorded use",{exact:true});
    assert.equal(await unused.count(),1);
    await snap("traffic-inactive");
    assert.equal(await page.locator(".arch-links path").count(),0);
    const token=jwt.sign({userId:"tester",permissions:["order:create"]},signing,{expiresIn:"5m"});
    const result=await fetch(address+"/api/v1/orders",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({code:"never-export"})});
    assert.equal(result.status,201);
    let sample;
    for(let i=0;i<90;i++){
      sample=(await op("integrationStatus")).integrations[0];
      if(sample.dead>0)break;
      await delay(100);
    }
    assert.ok(sample.dead);
    await refresh();
    await pane.getByText(sample.sent+(sample.sent===1?" attempt":" attempts"),{exact:true}).waitFor();
    await pane.getByText("100% failed",{exact:true}).waitFor();
    assert.equal(await unused.count(),0);
    await page.locator(".arch-links path").first().waitFor();
    assert.match(await pane.innerText(),new RegExp(sample.retried+(sample.retried===1?" retry":" retries")));
    assert.match(await pane.innerText(),new RegExp(sample.dead+" dead"));
    assert.doesNotMatch(await pane.innerText(),/never-export|Bearer /);
    await snap("traffic-map");
    const checked=await pane.getByRole("status").innerText();
    await page.getByRole("button",{name:"Select orders",exact:true}).press("Enter");
    await page.waitForURL(url=>url.searchParams.has("node"));
    await page.locator(".arch-node.current").getByRole("button",{name:"Select orders",exact:true}).waitFor();
    assert.equal(await pane.getByRole("status").innerText(),checked,"keep the timestamp and readings while inspecting the map");
    assert.match(await pane.innerText(),/100% failed/);
    await page.locator(".arch-links path").first().waitFor();
    await page.reload();
    await page.locator(".arch-traffic").waitFor();
    assert.equal(await page.locator(".arch-links path").count(),0);
    assert.doesNotMatch(await pane.innerText(),/100% failed/);
    assert.deepEqual(errors,[]);
 }finally{await manage("stop")}
});

async function checkWorkflowReadings(page,pane,snap) {
  const header=pane.getByRole("heading",{name:"Delivery activity",exact:true});
  const refresh=pane.getByRole("button",{name:"Refresh deliveries",exact:true});
  const inspect=pane.getByRole("button",{name:"Inspect record-invoice",exact:true});
  for(const width of [1440,768,320]){
    await page.setViewportSize({width,height:875});
    await page.emulateMedia({forcedColors:width===768?"active":"none"});
    await page.evaluate(width=>document.documentElement.style.fontSize=width===320?"200%":"",width);
    await refresh.scrollIntoViewIfNeeded();
    const layout=await pane.evaluate(el=>{
      const rows=[...el.querySelectorAll(".traffic-reading")];
      const readings=el.querySelector(".arch-traffic-results");
      return {
        joined:rows.every(row=>{
          const style=getComputedStyle(row);
          return parseFloat(style.borderRadius)===0 && parseFloat(style.borderWidth)===0 &&
            Math.abs(row.getBoundingClientRect().width-readings.getBoundingClientRect().width)<=1;
        }),
        fits:[el,readings,...rows,...el.querySelectorAll(".arch-traffic button")]
          .every(node=>node.scrollWidth<=node.clientWidth+1),
        gap:Math.round(rows[1].getBoundingClientRect().top-rows[0].getBoundingClientRect().bottom),
      };
    });
    await snap("workflow-readings-"+width);
    const card=page.locator(".arch-node.current header");
    const controls=await card.evaluate(el=>[...el.querySelectorAll("button")].map(btn=>{
      const {top,height,width}=btn.getBoundingClientRect();
      return {name:btn.getAttribute("aria-label"),y:top+height/2,height,width};
    }));
    assert.deepEqual(controls.map(c=>c.name),["Move orders","Select orders","Connect from orders","Expand orders"],
      "The editable orders card has all four header actions at "+width);
    assert.ok(controls.every(c=>c.width>0&&c.height>0&&Math.abs(c.y-controls[0].y)<1),
      "Move, select, connect and expand stay on one row at "+width);
    assert.ok(controls.every(c=>Math.abs(c.height-controls[0].height)<1),
      "All service header actions have equal height at "+width);
    assert.ok(layout.joined,"Adjacent delivery readings must share the inspector surface at "+width);
    assert.ok(layout.fits,"Delivery controls must fit the inspector at "+width);
    assert.ok(layout.gap>=0&&layout.gap<=1,"Exactly one joined separator at "+width);
    const [heading,action]=await Promise.all([header.boundingBox(),refresh.boundingBox()]);
    assert.ok(Math.abs((action.y+action.height/2)-(heading.y+heading.height/2))<=1,
      "The refresh control belongs in the activity header at "+width);
    await inspect.scrollIntoViewIfNeeded();
    if(width<1440)await snap("workflow-inspect-"+width);
    assert.ok(await inspect.evaluate(el=>{
      const box=el.getBoundingClientRect();
      return box.left>=-1 && box.right<=innerWidth+1 && box.top>=-1 && box.bottom<=innerHeight+1;
    }),"Contract inspection is reachable at "+width);
  }
  await page.evaluate(()=>document.documentElement.style.fontSize="");
  await page.setViewportSize({width:1440,height:875});
}

for(const runtime of ["go","node"])test(runtime+" traces both deliveries from one committed workflow transition",async t=>{
  const {manage,page,op,target,dialog,click,snap,errors,signing}=await setup(t,runtime,false,"transition");
  let running=false;
  try{
    const origin=await manage("start");
    running=true;
    const token=jwt.sign({userId:"tester",permissions:["order:create","order:read","order:changeStatus"]},signing,{expiresIn:"5m"});
    const shared="a".repeat(32);
    const headers={authorization:"Bearer "+token,"content-type":"application/json",traceparent:"00-"+shared+"-"+"b".repeat(16)+"-01"};
    const root=origin+"/api/v1/orders";
    const created=await fetch(root,{method:"POST",headers,body:JSON.stringify({code:"private-workflow-value"})});
    assert.equal(created.status,201);
    const {data}=await created.json();
    assert.ok(data.orderId);
    const step=await fetch(root+"/"+data.orderId+"/status",{method:"PATCH",headers,
      body:JSON.stringify({version:1,status:"held",reason:"Fixture"})});
    assert.equal(step.status,200);
    let source;
    for(let i=0;i<300;i++){
      source=await op("integrationStatus");
      if(source.integrations.every(item=>item.succeeded===1))break;
      await delay(100);
    }
    assert.equal(source.integrations.length,2);
    assert.deepEqual(source.integrations.map(item=>item.succeeded),[1,1]);
    assert.deepEqual([...new Set(source.traces.map(row=>row.traceId))],[shared]);
    const group=source.traces[0].eventGroup;
    assert.match(group,/^[a-f0-9]{32}$/);
    assert.ok(source.traces.every(row=>row.eventGroup===group));
    const before=await target("integrationStatus");
    assert.equal(before.traces.length,2);
    const stage=page.locator(".architecture-stage");
    await stage.getByRole("button",{name:/^Map view ·/}).press("Enter");
    await page.getByRole("option",{name:"Workflows",exact:true}).press("Enter");
    await stage.getByRole("button",{name:"Map view · Workflows",exact:true}).waitFor();
    const selectOwner=name=>stage.getByRole("button",{name:"Select "+name,exact:true}).first().press("Enter");
    await selectOwner("orders");
    const pane=page.locator(".arch-perspective");
    await pane.getByText(/open → held/).first().waitFor();
    const refresh=pane.getByRole("button",{name:"Refresh deliveries",exact:true});
    assert.equal(await refresh.count(),1,"Workflows must distinguish allowed transitions from observed deliveries");
    const attempts=pane.locator(".traffic-reading");
    assert.equal(await attempts.count(),0);
    await refresh.press("Enter");
    await pane.getByText(/2 of 2 contracts reported/).waitFor();
    assert.equal(await attempts.count(),2);
    for(const attempt of await attempts.all()){
      assert.match(await attempt.innerText(),/order · open → held/);
      assert.match(await attempt.innerText(),/1 attempt\b/);
      assert.doesNotMatch(await attempt.innerText(),/workflow-value|Bearer /);
    }
    await snap("workflow-execution");
    await checkWorkflowReadings(page,pane,snap);
    await selectOwner("invoicing");
    await pane.getByText(/No active transition deliveries/).waitFor();
    assert.equal(await attempts.count(),0);
    await selectOwner("orders");
    await pane.getByText(/2 of 2 contracts reported/).waitFor();
    await pane.getByRole("button",{name:"Inspect record-invoice",exact:true}).press("Enter");
    await dialog.getByText("Recent attempts · 1",{exact:true}).click();
    await click("Trace deliveries");
    await dialog.getByText("2 of 2 attempts confirmed",{exact:true}).waitFor();
    const result=await dialog.innerText();
    assert.match(result,/invoicing\.invoice/);
    assert.match(result,/invoicing\.reserve/);
    assert.match(result,/open → held/);
    assert.doesNotMatch(result,/private-workflow-value/i);
    for(const span of before.traces)assert.ok(result.includes(span.spanId)&&result.includes(span.parentSpanId));
    await snap("workflow-trace");
    // Two actual transitions can legitimately share their initiating trace.
    // Refresh must still only check the original transition and its two effects.
    const other=await fetch(root,{method:"POST",headers,body:JSON.stringify({code:"second-workflow-value"})});
    assert.equal(other.status,201);
    const otherID=(await other.json()).data.orderId;
    assert.notEqual(otherID,data.orderId);
    const again=await fetch(root+"/"+otherID+"/status",{method:"PATCH",headers,
      body:JSON.stringify({version:1,status:"held",reason:"Fixture"})});
    assert.equal(again.status,200);
    let latest;
    for(let i=0;i<300;i++){
      latest=await op("integrationStatus");
      if(latest.integrations.every(item=>item.succeeded===2))break;
      await delay(100);
    }
    assert.equal(latest.traces.length,4);
    assert.ok(latest.traces.every(row=>row.traceId===shared));
    const second=latest.traces.filter(row=>row.eventGroup!==group);
    assert.equal(second.length,2);
    assert.match(second[0].eventGroup,/^[a-f0-9]{32}$/);
    assert.equal(second[0].eventGroup,second[1].eventGroup);
    // Each target retains independently confirmed changes, even when the
    // two approvals share a trace. Distinguish them by the saved event ID.
    for(const linkId of ["record-invoice","record-reserve"]){
      const audit=await op("integrationDeliveries",{linkId,queue:"confirmed",version:1,after:""});
      assert.equal(audit.rows.length,2);
      assert.deepEqual(audit.rows.map(r=>r.eventGroup).sort(),[group,second[0].eventGroup].sort());
      assert.ok(audit.rows.every(r=>r.traceId===shared&&r.state==="confirmed"));
      assert.doesNotMatch(JSON.stringify(audit),/workflow-value|payload|Bearer /i);
    }
    const committed=await target("integrationStatus");
    assert.equal(committed.traces.length,4);
    await click("Refresh trace");
    await dialog.getByText("2 of 2 attempts confirmed",{exact:true}).waitFor();
    const refreshed=await dialog.innerText();
    assert.match(refreshed,/one saved change/i);
    for(const span of before.traces)assert.ok(refreshed.includes(span.spanId)&&refreshed.includes(span.parentSpanId));
    for(const span of second)assert.ok(!refreshed.includes(span.spanId));
    assert.doesNotMatch(refreshed,/workflow-value/);
    assert.deepEqual(await target("integrationStatus"),committed);
    assert.deepEqual(errors,[]);
  }finally{
    if(running)await manage("stop");
    await manage("stop",target);
  }
});
