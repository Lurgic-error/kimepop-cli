package scaffold

import (
	"encoding/json"
	"os/exec"
	"strings"
	"testing"
)

func TestPortableSDK(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket", "--fields", "title:string!")
	run(t, true, "sdk")
	for _, file := range []string{"client.mjs", "client.py", "Client.java", "Client.kt", "Client.swift", "Client.cs", "client.dart", "client.ts"} {
		data := read(t, "sdk/"+file)
		mustContain(t, data, "findTicket", "/api/v1/tickets/{ticketId}", "GET")
	}
	mustContain(t, read(t, "sdk/client.ts"), "TicketRequest", "TicketResponse", "title")
	mustContain(t, read(t, "sdk/README.md"), "findTicket", "Idempotency")
	var manifest struct {
		Version string
		Digest  string
	}
	if json.Unmarshal([]byte(read(t, "sdk/manifest.json")), &manifest) != nil || manifest.Version == "" || len(manifest.Digest) != 64 {
		t.Fatal(manifest)
	}
	write(t, "sdk/portable.test.mjs", `import {Client} from './client.mjs'
import assert from 'node:assert/strict'
let attempts=0
const sdk=new Client('https://api.invalid',{token:async refresh=>refresh?'new':'old',retries:1,fetch:async (url,options)=>{
 assert.equal(String(url),'https://api.invalid/api/v1/tickets/a%20b?page=2')
 assert.equal(options.redirect,'error')
 assert.equal(options.headers.Authorization,attempts===0?'Bearer old':'Bearer new')
 assert.equal(options.headers['Idempotency-Key'],'test')
 return new Response('{}',{status:[401,503,200][attempts++]})
}})
const res=await sdk.call('findTicket',{path:{ticketId:'a b'},query:{page:2},idempotencyKey:'test'})
assert.equal(res.status,200)
assert.equal(attempts,3)
for(const id of ['..','%2f','a/b','']) await assert.rejects(sdk.call('findTicket',{path:{ticketId:id}}))
let writes=0
const writer=new Client('https://api.invalid',{retries:2,fetch:async()=>{writes++;return new Response('{}',{status:503})}})
await assert.rejects(writer.call('createTicket',{body:{title:'x'}}),e=>e.status===503)
assert.equal(writes,1)
`)
	write(t, "sdk/portable_test.py", `from client import Client
c=Client('https://api.invalid')
req=c.request('findTicket',path={'ticketId':'a b'},token='test')
assert req.full_url=='https://api.invalid/api/v1/tickets/a%20b'
assert req.get_header('Authorization')=='Bearer test'
for value in ('..','', 'a/b','a%20b'):
    try: c.request('findTicket',path={'ticketId':value})
    except ValueError: pass
    else: raise AssertionError(value)
`)
	for _, args := range [][]string{{"node", "sdk/portable.test.mjs"}, {"node", "--test", "sdk/client.test.mjs"}, {"python3", "sdk/portable_test.py"}, {"go", "test", "./sdk"}} {
		if out, err := exec.Command(args[0], args[1:]...).CombinedOutput(); err != nil {
			t.Error(err, string(out))
		}
	}
	write(t, "sdk/client.py", "# owned")
	run(t, false, "sdk")
	if read(t, "sdk/client.py") != "# owned" {
		t.Fatal("lost edits")
	}
}
func TestClientMetadata(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket")
	write(t, "internal/modules/ticket/ticket.spec.json", `{"name":"ticket","fields":{"title":{"type":"string","description":"Short title","searchable":true,"required":true},"category":{"type":"enum","values":["a","b"]},"privateNote":{"type":"string","internal":true},"restricted":{"type":"string","classification":"restricted","writePermission":"ticket:write","readPermission":"ticket:restricted"}},"statuses":["opened","closed"],"transitions":{"opened":["closed"]}}`)
	run(t, true, "g")
	run(t, true, "sdk")
	data := read(t, "sdk/ui.json")
	if strings.Contains(data, "privateNote") || strings.Contains(data, "restricted") {
		t.Error("leaked hidden fields")
	}
	mustContain(t, data, "Short title", "category", "enum", "opened", "closed", "required", "columns", "label", "form", "actions", "search", "filters", "sort", "lookups", "navigation", "dashboard", "ticket:read")
	mustContain(t, read(t, "sdk/query.ts"), "useQuery", "queryKey", "principal")
	mustContain(t, read(t, "sdk/admin/index.html"), "viewport", "type=\"module\"", "choices.css")
	for _, name := range []string{"choices.css", "choices.mjs"} {
		if read(t, "sdk/admin/"+name) != string(asset("internal/core/portal/"+name)) {
			t.Fatal("portable and portal controls differ")
		}
	}
}
func TestOfflineManual(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket", "--fields", "title:string!", "--statuses", "open,closed")
	run(t, true, "g")
	manual := read(t, "docs/_generated/handbook.md")
	mustContain(t, manual, "erDiagram", "flowchart", "stateDiagram-v2", "sequenceDiagram", "ticket:read", "title", "open", "closed", "kp_records", "DATABASE_URL", "ticketId", "Event", "Backup", "Upgrade", "Threat", "Decision", "Change", "Deploy")
	if strings.Contains(manual, "<script") {
		t.Fatal("unsafe document")
	}
	run(t, true, "g")
	if manual != read(t, "docs/_generated/handbook.md") {
		t.Error("unstable documentation")
	}
}
func TestBrowserTransfer(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket")
	write(t, "internal/modules/ticket/ticket.spec.json", `{"name":"ticket","files":true,"fields":{"title":{"type":"string"}}}`)
	run(t, true, "sdk")
	write(t, "sdk/transfers.mjs", `import {Client} from './client.mjs'
import assert from 'node:assert/strict'
const pages=[]
const api=new Client('https://example.invalid',{fetch:async (url,options)=>{
 if(options.method==='GET'){
 const page=Number(url.searchParams.get('page'))
 assert.equal(url.searchParams.get('limit'),'1')
 return Response.json({data:[page],meta:{total:2}})
 }
 assert.equal(options.method,'POST')
 assert.equal(url.pathname,'/api/v1/tickets/1/files')
 assert.equal(await options.body.get('file').text(),'payload')
 return Response.json({})
}})
for await (const page of api.pages('listTickets',{},1)) pages.push(...page)
assert.deepEqual(pages,[1,2])
await api.upload('uploadFileTicket',new Blob(['payload']),'example.txt',{path:{ticketId:'1'}})
assert.throws(()=>api.upload('uploadFileTicket',new Blob([]),'../unsafe'))
`)
	if out, err := exec.Command("node", "sdk/transfers.mjs").CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
}

func TestSDKRevisionHistory(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket")
	run(t, true, "sdk")
	first := read(t, "sdk/CHANGELOG.md")
	mustContain(t, first, "findTicket")
	run(t, true, "m", "order")
	run(t, true, "sdk")
	second := read(t, "sdk/CHANGELOG.md")
	mustContain(t, second, "findOrder", first)
	run(t, true, "sdk")
	if read(t, "sdk/CHANGELOG.md") != second {
		t.Error("identical regeneration created a revision")
	}
}
