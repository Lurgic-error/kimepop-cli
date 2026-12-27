// The parent test supplies real Go implementations. Only intercept direct
// dependencies of the reference test. No expected values cross this boundary.
const fs = require("node:fs");
const Module = require("node:module");
const trace = require("../trace-node-assertions.cjs");
function call(method,...args) {
  const data=Buffer.from(JSON.stringify({method,args})+"\n");
  for(let offset=0;offset<data.length;) offset+=fs.writeSync(3,data,offset);
  const chunk=Buffer.alloc(16384);
  const chunks=[];
  do {
    const n=fs.readSync(4,chunk);
    if(!n) throw Error("replay pipe closed");
    chunks.push(Buffer.from(chunk.subarray(0,n)));
  } while(chunks.at(-1).at(-1)!==10);
  const result=JSON.parse(Buffer.concat(chunks));
  trace.bindReplay(method);
  if(result.error) throw new TypeError(result.error);
  return result.value;
}
// Retain declarations only for the Node-specific CommonJS writer. The
// compiler, diagnostics and permission registry under test come from Go.
const inputs = new WeakMap();
function checked(ErrorType, method, ...args) {
  try { return call(method, ...args); }
  catch (e) { throw new ErrorType(e.message); }
}
const load=Module.prototype.require;
Module.prototype.require=function(id) {
  const original=load.call(this,id);
  if(this.filename!==process.argv[1]) return original;
  const api=id.split("/").at(-1);
  const route=name=>(...args)=>call(name,...args);
  switch(api) {
    case "spec":return {...original,
      parseFieldsFlag:raw=>checked(original.SpecError,"fields",raw),
      normalizeSpec(raw) {
        const spec=checked(original.SpecError,"spec",raw);
        inputs.set(spec,raw);
        return spec;
      },
      serializeSpec(spec,options) {
        return original.serializeSpec(original.normalizeSpec(inputs.get(spec)),options);
      }};
    case "permissionRegistry":return {
      generatePermissionRegistry(specs) {
        const registry=call("permissions",specs.map(spec=>inputs.get(spec)));
        return "module.exports = "+JSON.stringify(registry)+";";
      }};
    case "projectConfig":return {...original,
      normalizeActorConfig:raw=>checked(original.ConfigError,"actor",raw,Object.keys(raw))};
    case "permissionResolver":return {resolvePermissions:route("resolve"),expandPermissions:route("expand")};
    case "authorize":return {hasPermission:route("allows")};
    case "passwords":return {...original,
      MIN_PASSWORD_LENGTH:call("minimum"),
      hashPassword:async value=>call("hash",value),
      verifyPassword:async (plain,stored)=>{
        // Preserve the exact oversized test fixture without timing a 30 MB JSON
        // round trip. The Go test restores the run before calling Verify.
        if(typeof stored==="string" && stored.length>1e6) {
          const parts=stored.split("$");
          const i=parts.findIndex(p=>p.length>1e6 && /^A+$/.test(p));
          if(i>=0){
            const n=parts[i].length;
            parts[i]="";
            return call("verify",plain,parts,i,n);
          }
        }
        return call("verify",plain,stored);
      }};
    case "tokens":return {...original,
      ACCESS_TOKEN_TTL:call("accessMinutes")+"m",
      REFRESH_TOKEN_TTL_DAYS:call("refreshDays"),
      mintRefreshToken() {
        const result=call("mint");
        result.expiresAt=new Date(result.expiresAt);
        return result;
      },
      refreshTokenMatches:route("matches"),
      signAccessToken(claims,opts) {
        // Node constructs negative fixtures the Go signer deliberately refuses.
        if(opts.expiresIn || opts.secret.length<32) return original.signAccessToken(claims,opts);
        return call("sign",claims,opts);
      },
      verifyAccessToken:route("decode"),
      hashRefreshToken:route("digest")};
    case "inflection":return {normalizeEntityName:route("names"),pluralize:route("plural"),singularize:route("singular")};
    default:return original;
  }
};
