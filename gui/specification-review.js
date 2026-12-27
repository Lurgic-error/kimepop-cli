// Only the installed Go CLI and the saved declarations take part. The browser
// supplies a task and revision, never file contents, a path or command flags.
const fs = require("node:fs");
const path = require("node:path");
const {promisify} = require("node:util");
const execute = promisify(require("node:child_process").execFile);
const {UserError} = require("../utils/project");
const withGoDeclarations = require("./go-declarations");

function isSpecificationTask(task) {
  return task === "fmt" || task === "spec-migrate" || task === "docs";
}

// Preserve key order, number literals (even beyond JS precision), string
// escapes and whitespace inside strings. Input has already been JSON checked.
function compact(raw) {
  return raw.replace(/"(?:[^"\\]|\\.)*"|[ \n\t\r]+/g, match => match.startsWith('"') ? match : "");
}

const mismatch = () => new UserError("The Go CLI returned an unexpected specification change. Review the files locally.");
async function stageSpecifications({task,root,cli,files,sources}) {
  if (!isSpecificationTask(task)) throw new UserError("Choose a specification tool.");
  if (task === "docs") return require("./go-tools").docs({root, cli, files, sources});
  if (!sources.size) return [];
  const {readComparisonJSON}=await import("./web/api-diff.mjs");
  return withGoDeclarations({root,cli,files,sources},async (binary,options)=>{
    const rawText=data=>new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(data);
    const expected=new Map();
    // Exact version insertion is the only permitted semantic change.
    for(const {rel} of sources.values()){
      try {
        const raw=rawText(files.get(rel).data);
        const spec=readComparisonJSON(raw);
        let text=compact(raw);
        if(task==="spec-migrate"&&!Object.hasOwn(spec,"specVersion"))text='{"specVersion":1,'+text.slice(1);
        expected.set(rel,text);
      } catch {
        throw new UserError("Check for invalid JSON or duplicate keys in "+rel+" before reviewing.");
      }
    }
    const run=async (...args)=>{
      try {
        const {stdout}=await execute(binary,["--offline",task,...args],{...options,timeout:30000});
        return stdout.trim().split(/\r?\n/).filter(Boolean).map(line=>line.split(path.sep).join("/")).sort();
      } catch {
        throw new UserError("The Go CLI could not check the saved specifications. Run Validate & export graph to find issues.");
      }
    };
    const dry=await run("--dry-run");
    const written=await run();
    const changes=[];
    let remaining=8<<20;
    for(const [rel,tokens] of expected){
      const old=files.get(rel);
      const file=path.join(options.cwd,rel);
      const stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.nlink!==1||(remaining-=stat.size)<0)throw mismatch();
      const data=fs.readFileSync(file);
      if(compact(rawText(data))!==tokens) throw mismatch();
      if(!data.equals(old.data)) changes.push({rel,old,next:{mode:old.mode,data}});
    }
    const names=changes.map(c=>c.rel).sort();
    if(dry.length!==names.length || written.length!==names.length ||
       names.some((rel,i)=>dry[i]!=="would format "+rel||written[i]!=="formatted "+rel))throw mismatch();
    return changes;
  });
}

module.exports={isSpecificationTask,stageSpecifications};
