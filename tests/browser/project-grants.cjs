const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const example = require("../fixtures/service-links.json");

async function legacyDraft(runtime="node") {
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const field = (name,type="string",required=false) => ({name,type,required,array:false,arg:""});
  const d = {version:1,name:"orders",database:"sqlite",nodeDatabase:"sqlite",runtime,enterprise:false,
    modules:[
      {name:"order",domain:"",statuses:[],fields:[field("code","string",true),field("count","integer")]},
      {name:"invoices",domain:"",statuses:[],service:"invoicing",fields:[field("reference","string",true),field("quantity","integer")]},
    ]};
  const old = {...example.integrations[0],targetModule:"invoices",permission:"invoices:create"};
  const untouched = {...old,id:"another-invoice"};
  d.architecture = {...architectureFor(d),integrations:[old,untouched]};
  return {d,old,untouched};
}

test("review a saved integration's old default without changing the service's roles or other links", async t => {
  const {d,old,untouched} = await legacyDraft();
  const server = await host({port:0,chooseFolder:null});
  t.after(()=>server.close());
  const browser = await browserType.launch();
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:950},reducedMotion:"reduce"});
  page.setDefaultTimeout(4500);
  const errors = [], writes = [];
  page.on("pageerror",error=>errors.push(error.message));
  page.on("request",r=>{if(r.method()!=="GET") writes.push(new URL(r.url()).pathname)});
  await page.addInitScript(design=>{
    if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1",JSON.stringify(design));
  },d);
  const read = ()=>page.evaluate(()=>JSON.parse(localStorage.getItem("kimepop.design.1")));
  const dialog = page.locator("dialog[open]").last();
  const button = (name,scope=dialog)=>scope.getByRole("button",{name,exact:true}).first();
  const snapshot = async (suffix)=>{
    if (process.env.KP_EVIDENCE) await page.screenshot({path:path.join(process.env.KP_EVIDENCE,"grant-"+suffix+".png")});
  };
  const origin = "http://127.0.0.1:"+server.address().port;
  await page.goto(origin+"/?view=fields");
  await button("Architecture",page).click();
  await button("Integrations",page).click();
  const architectureURL=page.url();
  const search = dialog.getByLabel("Search integrations");
  await search.fill(old.id);
  await button("Edit "+old.id).click();
  await button("Cancel").click();
  assert.equal(await search.inputValue(),old.id);
  assert.ok(await button("Edit "+old.id).evaluate(el=>el===document.activeElement));
  await button("Edit "+old.id).press("Enter");
  assert.deepEqual((await read()).architecture.integrations,[old,untouched]);
  await snapshot("opened");
  await button("Map fields").click();
  await dialog.getByRole("alert").filter({hasText:/permission/i}).waitFor();
  const review = button("Update draft permission");
  assert.ok(await review.evaluate(el=>el===document.activeElement));
  assert.match(await dialog.innerText(),/invoice:create/);
  assert.match(await dialog.innerText(),/invoices:create/);
  for (const [width,height,scheme,forced] of [[1440,950,"light","none"],[768,850,"dark","none"],[320,640,"dark","active"]]) {
    await page.setViewportSize({width,height});
    await page.emulateMedia({colorScheme:scheme,forcedColors:forced});
    await page.evaluate(w=>document.documentElement.style.fontSize=w===320?"200%":"100%",width);
    await review.scrollIntoViewIfNeeded();
    const sizes = await dialog.evaluate(d=>[d,d.querySelector(".body"),...d.querySelectorAll("footer button,.link-page button")]
      .filter(n=>n.clientWidth>0&&n.scrollWidth>n.clientWidth+1).map(n=>n.textContent.slice(0,48)));
    assert.deepEqual(sizes,[],String(width));
    await snapshot(String(width));
  }
  await review.press("Enter");
  assert.equal(await dialog.getByLabel("Contract version").inputValue(),"2");
  assert.deepEqual((await read()).architecture.integrations,[old,untouched]);
  await page.keyboard.press("Escape");
  await button("Keep editing").click();
  assert.equal(await dialog.getByLabel("Contract version").inputValue(),"2");
  await page.evaluate(()=>history.back());
  await button("Keep editing").click();
  assert.equal(page.url(),architectureURL);
  assert.equal(await dialog.getByLabel("Contract version").inputValue(),"2");
  assert.deepEqual((await read()).architecture.integrations,[old,untouched]);
  await page.evaluate(()=>document.documentElement.style.fontSize="100%");
  await page.setViewportSize({width:768,height:920});
  await page.emulateMedia({colorScheme:"dark",forcedColors:"none"});
  await button("Map fields").click();
  await button("Back").click();
  assert.equal(await dialog.getByLabel("Contract version").inputValue(),"2");
  await dialog.getByLabel("Contract version").fill("1");
  await button("Map fields").click();
  await button("Delivery policy").click();
  await button("Review integration").click();
  await dialog.getByRole("alert").filter({hasText:/version/i}).waitFor();
  assert.deepEqual((await read()).architecture.integrations,[old,untouched]);
  await dialog.getByLabel("Contract version").fill("3");
  await button("Map fields").click();
  await button("Delivery policy").click();
  await button("Review integration").click();
  assert.match(await dialog.innerText(),/invoice:create/);
  await snapshot("review");
  await button("Save integration").click();
  await dialog.waitFor({state:"hidden"});
  const current = {...old,version:3,permission:"invoice:create"};
  assert.deepEqual((await read()).architecture.integrations,[current,untouched]);
  await page.reload();
  await button("Integrations",page).click();
  await button("Edit "+old.id).click();
  assert.equal(await button("Update draft permission").count(),0);
  assert.deepEqual((await read()).architecture.integrations,[current,untouched]);
  assert.deepEqual((await read()).modules,d.modules);
  await button("Cancel").click();
  await button("Edit "+untouched.id).click();
  assert.equal(await dialog.getByLabel("Contract version").inputValue(),"1");
  await button("Update draft permission").click();
  await button("Cancel").click();
  await button("Discard changes").click();
  assert.equal(await button("Edit "+untouched.id).count(),1);
  assert.deepEqual((await read()).architecture.integrations,[current,untouched]);
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
});

for (const runtime of ["node","go"]) test(runtime+" existing source with two legacy grants keeps each correction in the draft until all are reviewed", {
  skip:runtime==="go"&&!process.env.KIMEPOP_GO?"Set KIMEPOP_GO for generated Go source.":false,
}, async t => {
  const {d,old,untouched} = await legacyDraft(runtime);
  const {plan} = await import("../../gui/web/design.mjs");
  const {architectureFiles} = require("../../gui/architecture");
  const {unzipSync} = require("fflate");
  const generate = require("../../gui/generate");
  const dir=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"kp-grant-review-"));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const root=path.join(dir,d.name);
  const current=structuredClone(d);
  for (const link of current.architecture.integrations) link.permission="invoice:create";
  const generated=unzipSync(await generate(plan(current),AbortSignal.timeout(30000)));
  for(const [name,bytes] of Object.entries(generated)){
    const target=path.resolve(dir,name);
    assert.ok(target.startsWith(root+path.sep));
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,bytes);
  }
  const load=name=>JSON.parse(fs.readFileSync(path.join(root,name)));
  const legacy=architectureFiles(load("services.json").services,d.architecture);
  for(const [name,bytes] of Object.entries(legacy))fs.writeFileSync(path.join(root,name),bytes);
  const installed=()=>load("project.kimepop.json").integrations;
  const server=await host({port:0,chooseFolder:async()=>root});
  t.after(()=>server.close());
  const browser=await browserType.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:940}});
  page.setDefaultTimeout(5000);
  const origin="http://127.0.0.1:"+server.address().port;
  await page.goto(origin+"/");
  const session=await page.evaluate(async()=>(await (await fetch("/choose",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})).json()).session);
  assert.ok(session);
  await page.goto(origin+"/?view=workspace&map=architecture#project="+session);
  const b=name=>page.getByRole("button",{name,exact:true}).last();
  const dialog=page.locator("dialog[open]").last();
  const correct=async id=>{
    await b("Integrations").click();
    await b("Edit "+id).click();
    await b("Update draft permission").click();
    await b("Map fields").click();
    await b("Delivery policy").click();
    await b("Review integration").click();
    if(id===old.id){
      // The source workspace uses a tab-scoped draft. Simulate a refused
      // storage write before confirming that the same edit can be retried.
      await page.evaluate(()=>{
        const save=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,value){
          if(this===sessionStorage&&key.startsWith("kimepop.map-draft.")){
            Storage.prototype.setItem=save;
            throw new DOMException("Storage full","QuotaExceededError");
          }
          return save.call(this,key,value);
        };
      });
      await b("Save integration").click();
      await dialog.getByRole("alert").filter({hasText:/store architecture edits/i}).waitFor();
      assert.match(await dialog.innerText(),/invoice:create/);
      assert.deepEqual(installed(),[old,untouched]);
    }
    await b("Save integration").click();
    assert.equal(await dialog.getByRole("alert").filter({hasText:/permission/i}).count(),0);
    await dialog.waitFor({state:"hidden"});
  };
  await correct(old.id);
  assert.deepEqual(installed(),[old,untouched]);
  const rejected=page.waitForResponse(r=>r.url()===origin+"/review");
  await b("Review architecture").click();
  assert.equal((await rejected).status(),422);
  assert.deepEqual(installed(),[old,untouched]);
  await page.reload();
  await correct(untouched.id);
  assert.deepEqual(installed(),[old,untouched]);
  await b("Review architecture").click();
  await b("Save architecture").click();
  await dialog.getByText("Workspace updated.",{exact:true}).waitFor({timeout:30000});
  const expected=[old,untouched].map(link=>({...link,version:2,permission:"invoice:create"}));
  assert.deepEqual(installed(),expected);
  for(const name of ["orders","invoicing"]) {
    assert.deepEqual(load("services/"+name+"/integrations/contracts.json").integrations,expected);
  }
});
