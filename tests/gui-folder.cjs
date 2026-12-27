const assert=require("node:assert/strict");
const test=require("node:test");

test("only installed desktop pickers can select a folder and keyboard cancellation never opens a project", async()=>{
  const choose = require("../gui/folder-picker");
  const check = async(platform, executable, env, result) => {
    let called=0;
    const picker=choose({platform,env,exists:file=>file===executable,run:async(file,args,opts)=>{
      ++called;
      assert.equal(file,executable);
      assert.ok(args.some(s=>s.includes("trusted")));
      assert.ok(args.every(s=>!s.includes("external-input")));
      assert.equal(opts.timeout,120000);
      assert.equal(opts.shell,false);
      return {stdout:result+(platform==="win32"?"\r\n":"\n")};
    }});
    assert.equal(await picker("external-input"),result);
    assert.equal(called,1);
  };
  await check("darwin","/usr/bin/osascript",{},"/tmp/An API ");
  await check("win32","C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",{SystemRoot:"C:\\Windows"},"C:\\Users\\Test\\a project");
  await check("linux","/usr/bin/zenity",{DISPLAY:":0"},"/tmp/An API ");
  await check("linux","/usr/bin/kdialog",{WAYLAND_DISPLAY:"wayland-0"},"/tmp/démo");
  for (const [platform, env,exists] of [["linux",{},true],["linux",{DISPLAY:":0"},false],["darwin",{},false],["other",{},true],["win32",{SystemRoot:".."},true]]){
    assert.equal(choose({platform,env,exists:()=>exists}),null);
  }
  for(const [platform,cause] of [["darwin",{stderr:"User canceled. (-128)"}],["linux",{code:1}],["win32",null]]){
    const picker=choose({platform,env:{SystemRoot:"C:\\Windows",DISPLAY:":0"},exists:()=>true,
      run:async()=>{if(cause)throw cause;return {stdout:""};}});
    assert.equal(await picker(),null);
  }
});

test("ambiguous, remote, relative and malformed picker output fail without echoing a private path",async()=>{
  const choose = require("../gui/folder-picker");
  for(const [platform,out] of [["darwin","relative"],["linux","file:///secret"],["linux","/tmp/secret\n/tmp/extra"],["darwin","/tmp/secret\u0000"],["win32","\\\\example.invalid\\secret"],["win32","/secret"],["win32","C:secret"],["linux",null]]){
    const picker=choose({platform,env:{SystemRoot:"C:\\Windows",DISPLAY:":0"},exists:()=>true,
      run:async()=>{if(out===null)throw Error("secret");return {stdout:out};}});
    await assert.rejects(picker(),e=>/folder picker/.test(e.message)&&!e.message.includes("secret"));
  }
});
