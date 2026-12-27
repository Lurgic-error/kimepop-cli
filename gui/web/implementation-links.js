import {button,checkbox,el,guardDialog,input,label,modal,picker,workflowState} from "./ui.js";
import {compareImplementation,dependencies,fileIndex,fileKey,kinds} from "./implementation-map.mjs";

const note=(...text)=>el("p",{class:"link-note"},...text);
const group=(...children)=>el("div",{class:"link-group"},...children);
const stack=(...children)=>el("div",{class:"link-section"},...children);
const fileCount=n=>n+" file"+(n===1?"":"s");
const states={unlinked:"No files linked",unchecked:"Source unavailable",matched:"Files match",changed:"Source changed",missing:"File missing"};
const origins={local:"No template baseline",edited:"Edited",original:"Template"};
const owner=r=>[r.service,r.module].filter(Boolean).join(" / ");
function badge(status){
  return el("span",{class:"link-chip implementation-"+status},states[status]);
}

function removeLinks(ctx,req,commit) {
  const files=req.implementation.files;
  const title="Unlink "+fileCount(files.length);
  const d=modal(title+"?",el("div",{class:"body"},
    el("strong",{},req.id+" · "+owner(req)),note("This removes the source references from the requirement. The files, service and saved tests stay in place."),
    group(...files.map(f=>el("code",{},f.path)))));
  d.classList.add("catalogue-form","source-confirmation");
  const back=button("Cancel",null,()=>d.close());
  d.append(el("footer",{},back,button(title,null,()=>{d.close();commit();},"danger")));
  ctx.signal.addEventListener("abort",()=>d.close(),{once:true});
  back.focus();
}

function editor(ctx,r,index,update) {
  const original=r.implementation;
  const files=new Map(original?.files.map(f=>[f.path,f.sha256]));
  const options=dependencies(ctx.a,r.service);
  const selectable=[...index.values()].filter(f=>f.service===r.service&&(!r.module||!f.module||r.module===f.module));
  const priority=f=>files.has(f.path)?0:f.origin==="original"?3:f.module===r.module?1:2;
  selectable.sort((a,b)=>priority(a)-priority(b)||a.path.localeCompare(b.path));
  let kind=original?.kind||"rule",dependency=original?.dependency||"";
  const read=()=>({kind,dependency,files:Array.from(files,([path,sha256])=>({path,sha256}))});
  const before=JSON.stringify(read());
  const dirty=()=>before!==JSON.stringify(read());
  const error=el("p",{role:"alert"});
  const summary=el("div",{class:"source-selection"});
  const list=el("div",{class:"implementation-files"});
  const search=input("",{role:"searchbox",maxlength:512,placeholder:"Find source files","aria-label":"Find source files"});
  const category=picker("Behavior",kinds,kind,v=>{kind=v;refresh()});
  const contract=options.size?picker("Dependency",Object.fromEntries([["","No dependency"],...options]),dependency,v=>{dependency=v;refresh()}):null;
  const fields=el("div",{class:"link-row"},label("Behavior",category),contract?label("Dependency",contract):null);
  const d=modal((original?"Review source":"Link source")+" · "+r.id,
    el("div",{class:"body"},stack(el("strong",{},owner(r)),note(r.criteria)),fields,
      summary,stack(el("h3",{},"Service files"),search,list),
      note("The project stores relative paths and SHA-256 digests. Linking files does not run code or change test results."),error));
  d.classList.add("catalogue-form","link-studio","implementation-editor");
  ctx.signal.addEventListener("abort",()=>d.close(),{once:true});
  function commit(binding){
    const next={...r};
    if(binding) next.implementation=binding;
    else delete next.implementation;
    try {
      update({...ctx.a,requirements:ctx.a.requirements.map(req=>req.id===r.id?next:req)});
      d.close();
    }catch(e){
      error.textContent=e.message;
      error.scrollIntoView({block:"nearest"});
    }
  }
  const submit=button("Save links","save",()=>{
    if(!files.size || !dirty() || compareImplementation({...r,implementation:read()},index).status!=="matched")return;
    commit(read());
  },"primary");
  const cancel=button("Cancel",null,()=>d.close());
  const remove=original?button("Unlink source",null,()=>removeLinks(ctx,r,()=>commit(null)),"plain"):null;
  d.append(el("footer",{},remove,cancel,submit));
  guardDialog(d,()=>r.id+" source links",dirty);
  const boxNodes=new Map();
  function refresh(){
    error.textContent="";
    const {status,files:selected}=compareImplementation({...r,implementation:read()},index);
    submit.disabled=!dirty()||!files.size||status!=="matched";
    if(remove)remove.disabled=dirty();
    summary.replaceChildren(el("h3",{},fileCount(selected.length)+" selected"));
    if(!selected.length){
      summary.append(note("Choose the files that implement this requirement."));
      return;
    }
    const choices=group();
    for(const file of selected){
      const current=file.current;
      const action=button("Remove "+file.path,"x",()=>{
        files.delete(file.path);
        const box=boxNodes.get(file.path);
        if(box)box.checked=false;
        refresh();
        search.focus();
      },"icon",true);
      const facts=stack(el("code",{},file.path),
        note(file.status==="changed"?"Recorded "+file.sha256.slice(0,12)+" · Current "+current.slice(0,12):
             file.status==="missing"?"Missing from this service":"SHA-256 · "+file.sha256.slice(0,12)));
      const use=file.status==="changed"?button("Use current version",null,()=>{
        files.set(file.path,current);
        refresh();
        (submit.disabled?search:submit).focus();
      }):null;
      choices.append(el("div",{class:"source-version"},facts,use,action));
    }
    summary.append(choices);
    if(status!=="matched")summary.append(note("Review each changed file. Remove missing links before saving."));
  }
  function filter(){
    const query=search.value.trim().toLowerCase();
    const matches=selectable.filter(f=>f.path.toLowerCase().includes(query));
    list.replaceChildren();
    boxNodes.clear();
    if(!matches.length){
      list.append(workflowState("empty",query?"No matching files":"No eligible source files",
        query?"Try a shorter filename.":"Check the module and refresh the workspace.",
        query?[button("Clear search",null,()=>{search.value="";filter();search.focus();})]:[]));
      return;
    }
    list.append(note(fileCount(matches.length)+" · "+r.service));
    const rows=group();
    list.append(rows);
    let count=0;
    function more(){
      const start=count;
      for(const f of matches.slice(count,count+40)){
        const box=checkbox(f.path,files.has(f.path),yes=>{
          if(yes) files.set(f.path,f.sha256);
          else files.delete(f.path);
          refresh();
        });
        boxNodes.set(f.path,box.querySelector("input"));
        box.append(stack(el("code",{},f.path),el("small",{},origins[f.origin]+" · "+f.sha256.slice(0,12))));
        rows.append(box);
        count++;
      }
      if(count<matches.length){
        const next=button("Show more files","down",()=>{next.remove();more()});
        list.append(next);
      }
      if(start)boxNodes.get(matches[start].path).focus();
    }
    more();
  }
  search.addEventListener("input",filter);
  refresh();
  filter();
  category.focus();
}

export function implementationLinks(ctx,content,cache,remember,save,create) {
  const {a}=ctx;
  const region=stack();
  const search=input(cache.sourceFilter||"",{role:"searchbox",placeholder:"Find a requirement, service or file",
    maxlength:512,"aria-label":"Find source links"});
  const count=el("p",{class:"link-note",role:"status"});
  const actions=el("div",{class:"catalogue-actions"});
  const add=ctx.readOnly?null:button("Add requirement","plus",()=>create((next,id)=>update(next,id)));
  const update=(next,id,anchor)=>{
    remember({sourceFocus:id,sourceTop:anchor?.getBoundingClientRect().top,sourceShown:shown});
    save(next);
  };
  const find=el("div",{class:"catalogue-filter source-search"},search,actions);
  content.append(stack(el("h3",{},"Source links"),note("Connect requirements to the files that implement them. Matching files confirm the recorded version only.")),
    find,count,region);
  let index,shown=cache.sourceShown||50,view=cache.sourceView||"requirements",attempt=0;
  function paint(restore=false) {
    const query=search.value.trim().toLowerCase();
    const links=a.requirements.filter(r=>r.implementation);
    const assigned=new Set(links.flatMap(r=>r.implementation.files.map(f=>fileKey(r.service,f.path))));
    const loose=index?[...index.values()].filter(f=>f.origin!=="original"&&!assigned.has(fileKey(f.service,f.path))):[];
    const header=el("div",{class:"source-switch"});
    if(index){
      const choices=picker("Show",{"requirements":"Requirements","files":"Unlinked files"},view,v=>{
        if(view===v)return;
        view=v;shown=50;search.value="";
        remember({sourceView:v,sourceFilter:"",sourceShown:shown});
        paint();
        actions.querySelector(".picker")?.focus();
      });
      header.append(choices);
    }else view="requirements";
    actions.replaceChildren(...(index?[header]:[]),...(add?[add]:[]));
    search.placeholder=view==="files"?"Find an unlinked file":"Find a requirement, service or file";
    const records=view==="files"?loose:a.requirements;
    const found=records.filter(r=>[r.service,r.module,r.id,r.path,r.criteria,r.owner,r.implementation?.kind,
      ...(r.implementation?.files.map(f=>f.path)||[])].some(v=>v&&v.toLowerCase().includes(query)));
    count.textContent=found.length+" of "+records.length+" "+(view==="files"?"file":"requirement")+(records.length===1?"":"s")+" · "+links.length+" linked";
    const list=group();
    region.replaceChildren();
    if(!index)region.append(note("Open the generated workspace folder to choose source files and compare versions."));
    if(view==="files")region.append(note("Edited files and files without a template baseline. Review ownership before linking a file."));
    const id=restore?cache.sourceFocus:null;
    const top=cache.sourceTop;
    if(id)remember({sourceFocus:null,sourceTop:null});
    if(!found.length){
      region.append(workflowState("empty",query?"No matching results":view==="files"?"No unlinked files":"No requirements yet",
        query?"Try a different name or ID.":view==="files"?"No edited or local files remain outside the source links.":"Add a requirement for a service or module to start linking its files.",
        query?[button("Clear search",null,()=>{search.value="";filter();search.focus();})]:[]));
    } else {
      region.append(list);
      const pos=id?found.findIndex(r=>r.id===id):-1;
      shown=Math.max(shown,pos+1);
      let offset=0;
      function more(){
        const start=offset;
        for(const r of found.slice(offset,shown)){
          if(view==="files"){
            list.append(el("article",{class:"source-line source-file",tabindex:"-1"},stack(el("code",{},r.path),note(owner(r)+" · "+origins[r.origin])),
              el("code",{},r.sha256.slice(0,12))));
          }else{
            const {status,files}=compareImplementation(r,index);
            const meta=r.implementation;
            const dep=meta?.dependency?dependencies(a,r.service).get(meta.dependency):"";
            const caption=meta?"Review source":"Link source";
            const edit=!index||ctx.readOnly?null:button(caption,meta?"search":"plus",()=>editor(ctx,r,index,next=>update(next,r.id,edit)));
            if(edit)edit.setAttribute("aria-label",caption+" for "+r.id);
            const facts=stack(el("div",{class:"link-row"},el("strong",{},r.id),badge(status)),
              note([owner(r),meta?kinds[meta.kind]:"",meta?fileCount(files.length):"",dep].filter(Boolean).join(" · ")),
              el("p",{},r.criteria));
            if(!index||ctx.readOnly)for(const f of files)facts.append(el("code",{},f.path));
            const line=el("article",{class:"source-line","aria-label":r.id,tabindex:"-1"},facts,edit);
            list.append(line);
            if(r.id===id)queueMicrotask(()=>{
              if(!line.isConnected)return;
              const target=edit||line;
              target.focus();
              const main=target.closest("#editor");
              if(main&&Number.isFinite(top)&&top>=main.getBoundingClientRect().top&&top+target.offsetHeight<innerHeight)
                main.scrollTop+=target.getBoundingClientRect().top-top;
            });
          }
          offset++;
        }
        if(offset<found.length){
          const next=button("Show more","down",()=>{
            next.remove();shown+=50;remember({sourceShown:shown});more();
          });
          region.append(next);
        }
        if(start){
          const first=list.children[start],edit=first.querySelector("button");
          if(edit)edit.focus();
          else{
            first.focus({preventScroll:true});
            first.scrollIntoView({block:"start",inline:"nearest"});
          }
        }
      }
      more();
    }
    if(id&&!found.some(r=>r.id===id)){
      count.textContent=id+" is outside this filter. "+count.textContent;
      search.focus();
    }
  }
  function filter(){
    shown=50;
    remember({sourceFilter:search.value,sourceShown:shown});
    paint();
  }
  search.addEventListener("input",filter);
  async function load(){
    const current=++attempt;
    search.disabled=true;
    region.replaceChildren(workflowState("loading","Reading source links","Checking files in the selected workspace."));
    try{
      const files=ctx.sourceInventory?await ctx.sourceInventory():null;
      if(ctx.signal.aborted||!region.isConnected||current!==attempt)return;
      index=files&&fileIndex(files);
      search.disabled=false;
      paint(true);
    } catch(error) {
      if(ctx.signal.aborted||!region.isConnected||current!==attempt)return;
      region.replaceChildren(workflowState("error","Could not check source files",error.message,[button("Check again","refresh",load)]));
    }
  }
  load();
}
