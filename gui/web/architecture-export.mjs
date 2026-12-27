// A safe projection of the visible design. Capture all inputs at click time.
// No source, owner details, endpoint bodies, URLs or authorization data leave
// the inspector. SVG, canvas and Mermaid share the same selected endpoints.
import {relationKinds} from "./project-model.mjs";
import {el,button,modal} from "./ui.js";
const palette={http:"#2f639d",event:"#6546a7",identifier:"#5d6474",data:"#07645b",rpc:"#975c12",external:"#814963"};
const lineStyle=e=>{
 if(e.status==="Proposed"||e.status==="Unresolved"||e.status==="Disabled")return [5,5];
 if(e.kind==="event")return [12,3,2,3];
 if(e.kind==="identifier"||e.kind==="data")return [2,4];
 return [];
};
const title=e=>[relationKinds[e.kind],e.contract||"Unresolved",e.version,e.status].filter(Boolean).join(" · ");
const simple=(s,limit)=>Array.from(s).length>limit?Array.from(s).slice(0,limit-1).join("")+"…":s;
const xml=s=>String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&apos;");
const mermaid=s=>String(s).replace(/[^a-zA-Z0-9 ._:/-]/gu,ch=>"#"+ch.codePointAt(0)+";");
const quantity=(n,unit)=>n+" "+unit+(n===1?"":"s");
const size=(n,edges)=>quantity(n,"service")+" · "+quantity(edges,"relationship");

export function snapshot(project,nodes,relationships){
 const visible=nodes.filter(n=>!n.card.hidden&&n.card.offsetWidth);
 if(!visible.length)throw Error("Clear a filter to include at least one service.");
 const x0=Math.min(...visible.map(n=>n.card.offsetLeft));
 const y0=Math.min(...visible.map(n=>n.card.offsetTop));
 const list=visible.map((n,i)=>({
    key:"S"+(i+1),id:n.id,label:n.label,
    detail:n.external?"External provider":[n.runtime==="go"?"Go":"Node.js",n.database,quantity(n.owns.length,"module")].join(" · "),
    x:n.card.offsetLeft-x0+52,y:n.card.offsetTop-y0+120,w:Math.max(205,n.card.offsetWidth),h:80
 }));
 const byId=new Map(list.map(n=>[n.id,n]));
 const pairs=new Map();
 const edges=relationships.map(e=>{
   if(!byId.has(e.from)||!byId.has(e.to))throw Error("Refresh the relationship filter before exporting.");
   const pair=byId.get(e.from).key+"-"+byId.get(e.to).key;
   const item={from:byId.get(e.from),to:byId.get(e.to),kind:e.kind,status:e.status,label:title(e)};
   if(!pairs.has(pair))pairs.set(pair,[]);
   pairs.get(pair).push(item);
   return item;
 });
 const routes=[];
 const height=Math.max(...list.map(n=>n.y+n.h))+56;
 const width=Math.max(520,Math.max(...list.map(n=>n.x+n.w))+60);
 for(const items of pairs.values()){
   const {from:a,to:b,kind}=items[0];
   const parallel=items.length>1;
   const style=parallel?[]:lineStyle(items[0]);
   const label=parallel?quantity(items.length,"contract"):items[0].label;
   const sameColumn=Math.abs(b.x-a.x)<Math.min(a.w,b.w)*.8;
   const side=(sameColumn?a.y<b.y:a.x<b.x)?1:-1;
   const tail=side===1?a.x+a.w:a.x;
   const head=sameColumn?(side===1?b.x+b.w:b.x):(side===1?b.x:b.x+b.w);
   const mid=tail+24*side;
   const start=a.y+28,finish=b.y+52;
   const direction=sameColumn?-side:side;
   const points=[[tail,start],[mid,start]];
   if(!sameColumn&&Math.abs(head-tail)>128){
      const lane=Math.min(a.y,b.y)-18;
      points.push([mid,lane],[head-direction*24,lane],[head-direction*24,finish]);
   }else points.push([mid,finish]);
   points.push([head,finish]);
   const arrow=[[head-direction*8,finish-5],[head,finish],[head-direction*8,finish+5]];
   routes.push({points,arrow,dash:style,color:parallel?"#50576a":palette[kind],label,
     description:items.map(item=>item.label).join(", "),x:mid,y:start});
 }
 return {name:project.name+" · "+project.version,caption:size(list.length,edges.length)+" · Design, including documented dependencies",height,width,list,routes,edges};
}

export function mermaidSource(scene){
 const out=["flowchart LR"];
 for(const n of scene.list)out.push('  '+n.key+'["'+mermaid(n.label)+" · "+mermaid(n.detail)+'"]');
 for(const e of scene.edges)out.push("  "+e.from.key+(lineStyle(e).length?" -.->":" -->")+'|"'+mermaid(e.label)+'"| '+e.to.key);
 return out.join("\n")+"\n";
}

function draw(scene,pen){
 const {width,height,list,routes}=scene;
 pen.box(0,0,width,height,0,"#f6f7fb");
 pen.text(simple(scene.name,Math.floor((width-88)/14)),44,44,24,700,"#1d2030");
 pen.text(simple(scene.caption,Math.floor((width-88)/8)),44,72,14,450,"#474d63");
 for(const r of routes){
   pen.line(r.points,r.color,r.dash,r.description);
   pen.line(r.arrow,r.color,[]);
 }
 for(const n of list){
   pen.box(n.x,n.y,n.w,n.h,10,"#ffffff","#8a93ac",n.label);
   pen.text(simple(n.label,Math.floor((n.w-32)/10)),n.x+16,n.y+32,17,650,"#202239");
   pen.text(simple(n.detail,Math.floor((n.w-32)/8)),n.x+16,n.y+57,13,450,"#484d62");
 }
}
export function svgSource(scene){
 const markup=['<svg xmlns="http://www.w3.org/2000/svg" width="'+scene.width+'" height="'+scene.height+'" viewBox="0 0 '+scene.width+" "+scene.height+'" role="img" font-family="system-ui,sans-serif"><title>'+xml(scene.name)+'</title><desc>'+xml(scene.caption)+'</desc>'];
 draw(scene,{
   box(x,y,w,h,r,fill,stroke,desc){
      markup.push('<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'" fill="'+fill+'" stroke="'+(stroke||"none")+'">'+(desc?"<title>"+xml(desc)+"</title>":"")+'</rect>');
   },
   text(s,x,y,size,weight,color){
      markup.push('<text x="'+x+'" y="'+y+'" font-size="'+size+'" font-weight="'+weight+'" fill="'+color+'">'+xml(s)+'</text>');
   },
   line(points,color,dash,desc){
      markup.push('<polyline points="'+points.map(p=>p.join(",")).join(" ")+'" fill="none" stroke-width="2" stroke="'+color+'" stroke-linejoin="round" stroke-dasharray="'+(dash.join(" ")||"none")+'">'+(desc?"<title>"+xml(desc)+"</title>":"")+'</polyline>');
   }
 });
 return markup.join("\n")+"\n</svg>";
}
async function png(scene){
 const scale=Math.min(2,8192/scene.width,8192/scene.height,Math.sqrt(16000000/(scene.width*scene.height)));
 if(scale<.12)throw Error("This layout is too large for a readable PNG. Choose SVG or filter the map.");
 const canvas=el("canvas",{width:Math.ceil(scene.width*scale),height:Math.ceil(scene.height*scale)});
 const c=canvas.getContext("2d");
 if(!c)throw Error("The browser cannot make a PNG. Choose SVG or Mermaid.");
 c.scale(scale,scale);
 draw(scene,{
   box(x,y,w,h,r,fill,stroke){
      c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=fill;c.fill();
      if(stroke){c.lineWidth=1;c.setLineDash([]);c.strokeStyle=stroke;c.stroke()}
   },
   text(s,x,y,size,weight,color){
      c.font=weight+" "+size+"px system-ui";c.fillStyle=color;c.fillText(s,x,y);
   },
   line(points,color,dash){
      c.beginPath();c.lineJoin="round";c.lineWidth=2;c.strokeStyle=color;c.setLineDash(dash);
      for(const [x,y] of points)c.lineTo(x,y);
      c.stroke();
   }
 });
 const result=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
 canvas.width=canvas.height=0;
 if(!result)throw Error("PNG could not be prepared. Choose SVG or Mermaid.");
 return result;
}
export function exportDiagram(ctx,scene,total){
 const feedback=el("p",{role:"status"});
 const error=el("p",{role:"alert"});
 const list=el("div",{class:"link-actions"});
 const d=modal("Export diagram",el("div",{class:"body"},
    el("strong",{},size(scene.list.length,scene.edges.length)),
    el("p",{},scene.edges.length===total?"Includes all displayed services and relationships.":"Uses the current filters. "+quantity(total-scene.edges.length,"relationship")+" excluded."),
    el("p",{},"SVG and PNG group parallel routes. Mermaid lists every contract. Includes service and database labels. Check the file before sharing."),
    list,feedback,error));
 ctx.signal.addEventListener("abort",()=>{if(d.open)d.close()},{once:true});
 for(const [format,type,ext] of [["SVG","image/svg+xml","svg"],["PNG","image/png","png"],["Mermaid","text/plain","mmd"]]){
    list.append(button("Download "+format,null,async()=>{
       const buttons=[...list.querySelectorAll("button")];
       for(const b of buttons)b.disabled=true;
       error.textContent="";feedback.textContent="Preparing "+format+"…";
       let url;
       try{
         const file=format==="PNG"?await png(scene):new Blob([format==="SVG"?svgSource(scene):mermaidSource(scene)],{type});
         if(!d.open||ctx.signal.aborted)return;
         url=URL.createObjectURL(file);
         const a=el("a",{href:url,download:"kimepop-architecture."+ext});
         document.body.append(a);a.click();a.remove();
         feedback.textContent=format+" download requested.";
       }catch(e){feedback.textContent="";error.textContent=e.message}
       finally{
         if(url)setTimeout(()=>URL.revokeObjectURL(url),60000);
         for(const b of buttons)b.disabled=false;
       }
    }));
 }
 d.append(el("footer",{},button("Done",null,()=>d.close())));
}
