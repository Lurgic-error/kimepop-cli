// Optional fixture refresh from this checkout. Run "node internal/scaffold/testdata/capture.cjs".
// The generated Go tests read the checked-in literals and never execute JS.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = process.cwd();
if (require.main === module) {
  const names = ['actorSnapshotGenerator', 'customActions', 'generatedReferencesRun', 'generators',
    'kimepopReference', 'permissionRegistry', 'projectConfig', 'refs', 'schemaIndexes', 'spec', 'specFreeText'];
  const cases = new Map();
  for (const name of names) {
    const test = 'tests/' + name + '.test.js';
    const binding=process.env.KIMEPOP_DECLARATION_TRACES;
    const args=binding?['--require','./scripts/trace-node-assertions.cjs']:[];
    const env=binding?{...process.env,KIMEPOP_ASSERTIONS:binding}:process.env;
    const result = spawnSync(process.execPath, [...args,'--require', __filename, test], {encoding:'utf8',env});
    if (result.status !== 0) throw new Error(test+' failed '+result.stdout+result.stderr);
    for (const line of result.stderr.split('\n')) {
      if (!line.startsWith('CASE ')) continue;
      const row = JSON.parse(line.slice(5));
      const {origin, ...contract} = row;
      const key = JSON.stringify(contract);
      if (!cases.has(key)) cases.set(key, JSON.stringify(row));
    }
  }
  if (!cases.size) throw new Error('No declarations captured');
  const file=path.join(__dirname,'node_contract.jsonl');
  const output=[...cases.values()].join('\n')+'\n';
  if(process.argv.includes('--check')) {
    if(fs.readFileSync(file,'utf8')!==output) throw Error('Node declaration fixture drift');
  } else fs.writeFileSync(file,output);
  console.log(cases.size, 'distinct declarations');
} else {
  // Preserve diagnostic assertions as well as success/failure. Only an
  // exception escaping the declaration under test owns the active matcher.
  const assert = require('node:assert/strict');
  const throws = assert.throws;
  let matcher;
  assert.throws = function(fn, expected, ...rest) {
    const previous = matcher;
    matcher = expected instanceof RegExp ? expected : undefined;
    try { return throws.call(this, fn, expected, ...rest); }
    finally { matcher = previous; }
  };
  const bindings=new Map();
  if(process.env.KIMEPOP_DECLARATION_TRACES) {
    const fixture=fs.readFileSync(path.join(__dirname,'node_contract.jsonl'),'utf8');
    fixture.trimEnd().split('\n').forEach((line,i)=>{
      const {origin,...contract}=JSON.parse(line);
      bindings.set(JSON.stringify(contract),i+1);
    });
  }
  for (const [libName, names] of [['spec',['normalizeSpec','parseFieldsFlag']],['projectConfig',['normalizeActorConfig']]]) {
    const lib = require(path.join(root,'utils',libName));
    for (const method of names) {
      const original=lib[method];
      lib[method]=function(...args) {
        // Report the declaration call site, even when a temporary-directory
        // helper appears first in newer Node stacks.
        const src = new Error().stack.split('\n').find(s=>s.includes('.test.js:') && !/at (?:async )?inScratch \(/.test(s))?.match(/tests\/([^/]+?)\.test\.js:(\d+)/);
        if (!src || args[0]===undefined) return original.apply(this,args);
        const row = {origin:src[1]+':'+src[2],method,input:args[0]};
        try {
          const r = original.apply(this,args);
          row.valid=true;
          if (method==='normalizeSpec' && args[1]?.refTargets) {
            const targets = {};
            for (const ref of r.refFields) {
              const fields = args[1].refTargets[ref.target || ref.to]?.fields;
              if (Array.isArray(fields) && ref.copy?.length) {
                targets[ref.to]=Object.fromEntries(fields.map(f=>[f.name,{type:f.type,array:f.array,values:f.values}]));
              }
            }
            if (Object.keys(targets).length) row.targets=targets;
          }
          if (method==='normalizeActorConfig') row.output={actor:Object.fromEntries(r.map(f=>[f.name,{type:f.type,index:f.index,description:f.description,example:f.example}]))};
          if (method==='parseFieldsFlag') row.output={fields:r};
          if (method==='normalizeSpec') row.output={id:r.naming.idField,display:r.display,status:r.initialStatus,
            domain:r.domain,description:r.description,businessContext:r.businessContext,statuses:r.statuses,transitions:r.transitions,
            updatable:r.updatableFields.map(f=>f.name).sort(),inputOnly:r.inputOnlyFields.map(f=>f.name).sort(),sortable:[...r.sortableFields].sort(),
            actionRules:Object.fromEntries(r.customActions.map(a=>[a.name,{
              name:a.key,target:a.target,path:a.path,from:a.from,to:a.to,uses:a.uses,transaction:a.transaction,
              input:Object.fromEntries(a.input.map(({name,refStatus,...field})=>[name,{...field,status:refStatus}])),
              set:Object.fromEntries(a.set.map(({field,source,value})=>[field,source==="input"?"input."+value:source==="literal"?{literal:value}:source]))
            }])),
            fields:Object.fromEntries(r.fields.map(({name,copy,refStatus,copyOf,example,...field})=>[name,{
              ...field,status:refStatus,copy:copy && Object.fromEntries(copy.map(c=>[c.local,c.source])),
              example
            }])),
            bulk:r.bulk, permissions:r.permissions,managed:r.managedStatuses, singular:r.naming.camelSingular, plural:r.naming.kebabPlural,
            settable:r.settableFields.map(f=>f.name).sort(), persisted:r.persistedFields.map(f=>f.name).sort(),queryable:r.queryableFields.map(f=>f.name).sort(),
            path:r.basePath,actions:r.actions,custom:r.customActions.map(a=>[a.name,a.method,a.permission,a.eventName])};
          return r;
        } catch(err) {
          row.valid=false;
          if (matcher) {
            if (!['','i'].includes(matcher.flags)) throw Error('unsupported flags '+matcher.flags);
            row.diagnostic=(matcher.ignoreCase?'(?i)':'')+matcher.source;
          }
          throw err;
        }
        finally {
          const data=JSON.stringify(row,(_,v)=>v instanceof RegExp?v.source:v);
          if(bindings.size) {
            const {origin,...contract}=JSON.parse(data);
            const number=bindings.get(JSON.stringify(contract));
            if(!number) throw Error('unrecognized reference declaration at '+origin);
            require('../../../scripts/trace-node-assertions.cjs').bindDeclaration(number);
          }
          console.error('CASE '+data);
        }
      };
    }
  }
}
