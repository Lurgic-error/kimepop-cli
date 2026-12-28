import {choiceGroup} from './choices.mjs'
import {Client} from '../client.mjs'
const $=s=>document.querySelector(s), results=$('#results'),status=$('[role=status]'),nav=$('nav [role=group]')
const modules=choiceGroup(nav,'Choose a module')
let current
const add=(parent,name,value='')=>{
 const item=document.createElement(name)
 item.textContent=value
 parent.append(item)
 return item
}
// Keep horizontal comparison keyboard-accessible only when it overflows.
const fitTable=()=>{
 if(results.scrollWidth>results.clientWidth)results.tabIndex=0
 else results.removeAttribute('tabindex')
}
const observer=new ResizeObserver(fitTable)
observer.observe(results)
const metadata=fetch('../ui.json',{redirect:'error'}).then(r=>r.json())
window.addEventListener('kimepop:session',async event=>{
 current?.abort()
 const session=current=new AbortController()
 results.replaceChildren();fitTable();nav.replaceChildren();modules.rebuild()
 $('#heading').textContent='Records'
 status.textContent='Sign in to view records'
 const {token,permissions}=event.detail||{}
 if(!token||!Array.isArray(permissions))return
 try{
 const ui=await metadata
 if(session.signal.aborted)return
 const client=new Client(location.origin,{token:async()=>token})
 status.textContent='No modules available'
 let request
 for(const link of ui.navigation){
 if(!permissions.includes(link.permission))continue
 status.textContent='Choose a module'
 const button=add(nav,'button',link.label)
 button.onclick=async()=>{
 request?.abort()
 const load=request=new AbortController()
 const signal=AbortSignal.any([session.signal,load.signal])
 for(const item of nav.children)item.setAttribute('aria-current',String(item===button))
 modules.sync()
 results.replaceChildren();fitTable()
 $('#heading').textContent=link.label;status.textContent='Loading…'
 try{
 const response=await client.call(link.operation,{signal,query:{limit:50}})
 const {data}=await response.json()
 if(signal.aborted)return
 const table=document.createElement('table'),head=add(add(table,'thead'),'tr'),body=add(table,'tbody')
 const columns=ui.modules[link.key].columns
 for(const field of columns)add(head,'th',field.label)
 for(const record of data){
 const row=add(body,'tr')
 for(const {key} of columns)add(row,'td',record[key]??'')
 }
 status.textContent=data.length?'Showing '+data.length:'No records'
 results.replaceChildren(table);fitTable()
 }catch{if(!signal.aborted)status.textContent='Unable to load records'}
 }
 }
 modules.rebuild()
 }catch{if(!session.signal.aborted)status.textContent='Unable to load modules'}
})
