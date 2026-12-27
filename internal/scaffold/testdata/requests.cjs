// Live reference for the Go contract test. Only the freshly generated Node
// module runs here. Authentication is fixed to the same synthetic dev actor.
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const express = require("express");
const mongoose = require("mongoose");
const request = require("supertest");
const { connect } = require("../../../tests/integration/mongo");
delete process.env.KIMEPOP_TEST_MONGO_URI;
const cli = path.resolve(__dirname, "../../../bin/cli.js");
const cwd = path.resolve(process.argv[2]);
const service = path.join(cwd, "reference");
const src = path.join(service, "src");

async function run() {
  execFileSync(process.execPath, [cli, "new", "reference"], {cwd});
  execFileSync(process.execPath, [cli, "m", "widget", "-f", "name:string!,quantity:number,cost:money(20,2),points:coordinates[],profile:object(start:dateOnly!,rating:percentage(5,2))", "--statuses", "draft,active,approved,archived"], {cwd:service});
  require("node:fs").writeFileSync(path.join(service,"kimepop.config.js"), 'module.exports = {"actor":{"joined":"date","office":"string"}};');
  const specPath = path.join(src,"modules/widget/widget.spec.js");
  const spec = require(specPath);
  spec.transitions = {};
  spec.customActions = {
    estimate: {target:"query",input:{amount:"number",enabled:"boolean",flags:"boolean[]",labels:"string[]"}},
    approve: {from:["draft"],to:"approved",input:{reason:"string!"},event:"APPROVED",transaction:true},
  };
  Object.assign(spec.fields,{
    transient:{type:"string",inputOnly:true},
    locked:{type:"string",updatable:false},
    server:{type:"string",internal:true},
    related:{type:"ref",to:"widget",status:["active"]},
    dates:{type:"date",array:true}, flags:{type:"boolean",array:true}
  });
  require("node:fs").writeFileSync(specPath, "module.exports = "+JSON.stringify(spec)+";");
  execFileSync(process.execPath, [cli, "generate"], {cwd:service});
  // Echo the validated query so both services expose exactly what a hook receives.
  require("node:fs").writeFileSync(path.join(src,"modules/widget/actions/estimate/estimate.hook.js"),
    "module.exports = () => async ({input}) => ({data: input});");
  const cleanup = [];
  try {
    const db = await connect({after(fn){ cleanup.push(fn); }}, {replicaSet:true});
    await mongoose.connect(`mongodb://127.0.0.1:${db.port}/${db.name}?replicaSet=rs0`);
    // The generated action registry imports db.js lazily. Reuse the isolated replica set.
    const database = require.resolve(src+"/db");
    require.cache[database] = {id:database,filename:database,loaded:true,exports:{mongoose}};
    const logger = {warn(){},error(){},info(){},debug(){},child(){return this;}};
    const log = require.resolve(src+"/core/logging/logger");
    require.cache[log] = {id:log, filename:log, loaded:true, exports:{logger}};
    const {makeControllerCallback} = require(src+"/core/utils/controllerCallback");
    const {eventsHandler} = require(src+"/core/events");
    const {errorHandler,notFound} = require(src+"/middleware/errorHandler");
    const module = require(src+"/modules/widget")({
      makeControllerCallback, eventsHandler, mongoose, logger,
      authenticate(req,res,next){
        req.user={userId:"dev-user", fullName:"Local Developer", email:"dev@localhost",joined:"2024-01-02T00:00:00.000Z",permissions:["*"]};
        next();
      }
    });
    await mongoose.model("widget").init();
    const app = express();
    app.use(express.json());
    app.use("/api/v1/widgets",module.routes);
    app.use(notFound);
    app.use(errorHandler);
    const results=[];
    let id;
    for (const [method,suffix,input,rule] of JSON.parse(require("node:fs").readFileSync(0,"utf8"))) {
      const url = "/api/v1/widgets"+suffix.replaceAll("@",id);
      const req = request(app)[method.toLowerCase()](url).set("Connection","close");
      if(rule==="no-total") req.set("Prefer","count=none");
      if(input) req.send(JSON.parse(JSON.stringify(input).replaceAll('@', id)));
      const {status,body} = await req;
      if (method==="POST" && status===201 && body.data.widgetId) id=body.data.widgetId;
      results.push({status,body});
    }
    process.stdout.write(JSON.stringify(results));
  } finally {
    await mongoose.connection.close();
    for(const fn of cleanup) await fn();
  }
}
run().catch(err=>{console.error(err);process.exitCode=1;});
