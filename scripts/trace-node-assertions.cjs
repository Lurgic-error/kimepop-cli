// Preload only in the independent reference audit. Never capture values,
// messages or return data. Each test process writes its own private file.
const Module = require("node:module");
const path = require("node:path");
const fs = require("node:fs");
const {AsyncLocalStorage} = require("node:async_hooks");
const context = new AsyncLocalStorage();
const original = Module.prototype.require;
const root = path.join(process.cwd(),"tests")+path.sep;
const results = [];

function locate() {
  const frame = new Error().stack.split("\n").find(line=>line.includes(root)&&/\.test\.js:\d+:\d+/.test(line));
  if (!frame) throw Error("missing reference source");
  return "tests/"+frame.slice(frame.indexOf(root)+root.length).replace(/\)$/, "");
}

function wrap(test) {
  return new Proxy(test,{get(fn,key,receiver) {
    // node:test exposes the callable as its own named test export too.
    if (key==="test" && fn.test===fn) return receiver;
    return Reflect.get(fn,key,receiver);
  },apply(fn,self,args) {
    const name=args[0], source=locate(), callback=args.at(-1);
    if(typeof callback==="function") {
      args[args.length-1]=function(...params) {
        const data={source,name,assertions:{}};
        results.push(data);
        const t=params[0];
        if(t?.test) t.test=wrap(t.test.bind(t));
        return context.run(data,()=>callback.apply(this,params));
      };
    }
    return fn.apply(self,args);
  }});
}

function countAssertion(key) {
  const data=context.getStore();
  if(!data) return;
  const site=locate()+" "+key;
  data.assertions[site]=(data.assertions[site]||0)+1;
}

Module.prototype.require=function(id) {
  const mod=original.call(this,id);
  if(!this.filename?.endsWith(".test.js") || !this.filename.startsWith(root)) return mod;
  if(id==="node:test") return wrap(mod);
  if(id!=="node:assert/strict") return mod;
  return new Proxy(mod,{apply(target,self,args) {
    countAssertion("assert");
    return Reflect.apply(target,self,args);
  },get(target,key) {
    const method=target[key];
    if(typeof method!=="function"||key==="AssertionError") return method;
    return function(...args) {
      countAssertion(key);
      return method.apply(this,args);
    };
  }});
};

process.on("exit",()=>{
  if(results.length) fs.writeFileSync(path.join(process.env.KIMEPOP_ASSERTIONS,process.pid+".json"),JSON.stringify(results),{flag:"wx",mode:0o600});
});

// Declaration capture runs separately from the unmodified reference trace.
// Associate only the checked-in fixture number, never argument values.
exports.bindDeclaration=function(number) {
  const owner=context.getStore();
  if(owner) (owner.declarations??=[]).push(number);
};

// Count calls made inside a test. Suite setup is intentionally separate.
exports.bindReplay=function(method) {
  const owner=context.getStore();
  if(owner) {
    const calls=owner.calls??={};
    calls[method]=(calls[method]||0)+1;
  }
};
