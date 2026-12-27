package scaffold

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestSignedExtensions(t *testing.T) {
	startProject(t)
	pub, key, _ := ed25519.GenerateKey(nil)
	trusted, _ := json.Marshal(map[string]string{"publisher": base64.StdEncoding.EncodeToString(pub)})
	t.Setenv("KIMEPOP_EXTENSION_KEYS", string(trusted))
	bundle := func(name string, m object) {
		raw, _ := json.Marshal(m)
		packet := object{"key": "publisher", "manifest": raw, "signature": ed25519.Sign(key, append([]byte("kimepop-extension-v1\x00"), raw...))}
		data, _ := json.Marshal(packet)
		write(t, name, string(data))
	}
	const lock = ".kimepop/extensions.lock.json"
	base := object{"name": "address", "version": "v1.0.0", "minimum": "v0.4.0", "maximum": "v1.0.0", "description": "Reusable address", "fragment": object{"fields": object{"area": "string!"}}}
	report := object{"name": "listing", "version": "v2.0.0", "minimum": "v0.4.0", "maximum": "v1.0.0", "description": "Print names", "requires": object{"address": "v1.0.0"}, "commands": object{"names": "{{.Project}}:{{range .Modules}}{{.}} {{end}}"}, "tests": []object{{"command": "names", "project": "sample", "modules": []string{"one", "two"}, "expected": "sample:one two "}}}
	bundle("report.json", report)
	run(t, false, "add", "report.json")
	base["minimum"] = "v9.0.0"
	bundle("bad.json", base)
	run(t, false, "add", "bad.json")
	base["minimum"] = "v0.4.0"
	bundle("base.json", base)
	run(t, true, "add", "base.json", "--dry-run")
	if _, err := os.Stat(lock); !os.IsNotExist(err) {
		t.Fatal("dry run wrote lock")
	}
	run(t, true, "add", "base.json")
	installed := read(t, lock)
	run(t, true, "extension", "disable", "address", "--dry-run")
	if read(t, lock) != installed {
		t.Fatal("disable preview changed the lock")
	}
	run(t, true, "extension", "disable", "address")
	run(t, false, "extension", "bind", "address", "location")
	run(t, false, "add", "report.json")
	run(t, true, "extension", "test")
	run(t, true, "extension", "enable", "address")
	if read(t, lock) != installed {
		t.Fatal("resume changed original pin")
	}
	run(t, true, "add", "report.json")
	run(t, false, "extension", "disable", "address")
	run(t, true, "extension", "disable", "listing")
	run(t, false, "extension", "run", "listing", "names")
	run(t, false, "remove", "address")
	run(t, true, "extension", "enable", "listing")
	before := read(t, lock)
	mustContain(t, before, "sha256", "listing", "v1.0.0")
	run(t, false, "remove", "address")
	run(t, true, "extension", "test")
	mustContain(t, run(t, true, "extension", "docs"), "Print names", "names", "address")
	run(t, true, "m", "building")
	const file = "internal/modules/building/building.spec.json"
	write(t, file, `{"name":"building","imports":["extension:address"],"fields":{"name":"string!"}}`)
	run(t, true, "g")
	mustContain(t, read(t, "internal/modules/building/module_gen.go"), "area")
	mustContain(t, run(t, true, "extension", "run", "listing", "names"), "inventory:building")
	run(t, false, "extension", "run", "listing", "unknown")
	write(t, lock, strings.Replace(before, "publisher", "other", 1))
	run(t, false, "g")
	write(t, lock, before)
	t.Setenv("KIMEPOP_EXTENSION_KEYS", "{}")
	run(t, false, "extension", "test")
	t.Setenv("KIMEPOP_EXTENSION_KEYS", string(trusted))
	run(t, true, "remove", "listing")
	run(t, false, "extension", "disable", "address")
	run(t, false, "remove", "address")
	write(t, file, `{"name":"building","fields":{"name":"string!"}}`)
	run(t, true, "remove", "address")
	run(t, false, "g", "unknown")
	run(t, true, "g")
	report["requires"] = object{}
	report["tests"] = []object{{"command": "names", "project": "bad", "expected": "wrong"}}
	bundle("bad.json", report)
	run(t, false, "add", "bad.json")
	bundle("tamper.json", base)
	var packet object
	if err := json.Unmarshal([]byte(read(t, "tamper.json")), &packet); err != nil {
		t.Fatal(err)
	}
	packet["signature"] = make([]byte, 64)
	write(t, "tamper.json", string(pretty(packet)))
	run(t, false, "add", "tamper.json")
}

func TestExtensionSafety(t *testing.T) {
	startProject(t)
	for _, body := range []string{`{{range .Modules}}{{range $.Modules}}x{{end}}{{end}}`, `{{printf "%s" .Project}}`, `{{template "demo" .}}`, `{{.Secret}}`} {
		m := extensionManifest{Commands: map[string]string{"demo": body}}
		if _, err := m.render("demo", "foo", []string{"demo"}); err == nil {
			t.Errorf("accepted unsafe template %s", body)
		}
	}
	pub, key, _ := ed25519.GenerateKey(nil)
	trust, _ := json.Marshal(map[string][]byte{"key": pub})
	t.Setenv("KIMEPOP_EXTENSION_KEYS", string(trust))
	raw := []byte(`{"name":"address","version":"v1.0.0","minimum":"v0.1.0","maximum":"v1.0.0","description":"field","fragment":{"fields":{"tag":"string"}}}`)
	packet := extensionBundle{"key", raw, ed25519.Sign(key, append([]byte("kimepop-extension-v1\x00"), raw...))}
	write(t, "extension.json", string(pretty(packet)))
	p := project{root: "."}
	var err error
	p.extensions, err = loadExtensions(".")
	if err != nil {
		t.Fatal(err)
	}
	run(t, true, "add", "extension.json")
	before := read(t, extensionLock)
	if err = p.extensionCommand("add", []string{"extension.json"}, false, io.Discard); err == nil {
		t.Fatal("accepted stale lock")
	}
	write(t, ".kimepop/extensions.update", "owned")
	run(t, false, "remove", "address")
	if read(t, extensionLock) != before || read(t, ".kimepop/extensions.update") != "owned" {
		t.Fatal("competing writer lost lock")
	}
}

func TestExtensionFieldTypes(t *testing.T) {
	startProject(t)
	pub, key, _ := ed25519.GenerateKey(nil)
	trust, _ := json.Marshal(map[string][]byte{"key": pub})
	t.Setenv("KIMEPOP_EXTENSION_KEYS", string(trust))
	raw := []byte(`{"name":"postal","version":"v1.0.0","minimum":"v0.1.0","maximum":"v1.0.0","description":"Postal codes","types":{"postcode":{"type":"string","required":true,"validator":"district"}},"fragment":{"validators":{"district":{"countryField":"country","patterns":{"TZ":"^[0-9]{5}$"},"code":"POSTCODE","messages":{"en":"Invalid postal code"}}}}}`)
	packet := extensionBundle{"key", raw, ed25519.Sign(key, append([]byte("kimepop-extension-v1\x00"), raw...))}
	write(t, "postal.json", string(pretty(packet)))
	run(t, true, "add", "postal.json")
	run(t, true, "m", "office")
	file := "internal/modules/office/office.spec.json"
	const spec = `{"name":"office","imports":["extension:postal"],"fields":{"country":"country!","zip":"extension:postal/postcode"}}`
	write(t, file, spec)
	run(t, true, "g")
	s, err := readSpec(".", file)
	if err != nil {
		t.Fatal(err)
	}
	if f := s.Fields["zip"]; f.Type != "string" || !f.Required || f.Validator != "district" {
		t.Fatal(f)
	}
	if _, err = compile("office", s, nil); err != nil {
		t.Fatal(err)
	}
	mustContain(t, read(t, "internal/modules/office/module_gen.go"), "POSTCODE")
	write(t, file, strings.Replace(spec, "/postcode", "/unknown", 1))
	run(t, false, "validate")
	write(t, file, strings.Replace(spec, `"imports":["extension:postal"],`, "", 1))
	run(t, false, "g")
	run(t, false, "remove", "postal")
}

func TestExtensionProviders(t *testing.T) {
	startProject(t)
	pub, key, _ := ed25519.GenerateKey(nil)
	trust, _ := json.Marshal(map[string][]byte{"key": pub})
	t.Setenv("KIMEPOP_EXTENSION_KEYS", string(trust))
	bundle := func(providers string) {
		raw := []byte(`{"name":"sample","version":"v1.0.0","minimum":"v0.1.0","maximum":"v1.0.0","description":"Project adapters","providers":` + providers + `}`)
		packet := extensionBundle{"key", raw, ed25519.Sign(key, append([]byte("kimepop-extension-v1\x00"), raw...))}
		write(t, "sample.json", string(pretty(packet)))
	}
	for _, invalid := range []string{`{"payment":"../external"}`, `{"payment":"https://invalid.test"}`, `{"unknown":"sample"}`} {
		bundle(invalid)
		run(t, false, "add", "sample.json")
	}
	bundle(`{"payment":"sample","notification":"sample","authentication":"sample","authorization":"sample","storage":"sample","publisher":"sample"}`)
	run(t, true, "add", "sample.json")
	run(t, true, "g")
	if err := os.MkdirAll("internal/adapters/sample", 0700); err != nil {
		t.Fatal(err)
	}
	write(t, "internal/adapters/sample/provider.go", `package sample
import (
 "context"
 "errors"
 "kimepop.local/inventory/internal/application/ports"
)
type adapter struct{}
func NewPayment()ports.Payment{return adapter{}}
func NewAuthentication()ports.Authentication{return adapter{}}
func NewAuthorization()ports.Authorization{return adapter{}}
func NewNotification()ports.Notification{return adapter{}}
func NewStorage()ports.Storage{return adapter{}}
func NewPublisher()ports.Publisher{return adapter{}}
func (adapter)Charge(_ context.Context,p ports.Charge)(string,error){if p.MinorUnits!=130||p.Currency!="TZS"{return "",errors.New("wrong amount")};return p.ID,nil}
func (adapter)Authenticate(_ context.Context,token string)(ports.Principal,error){if token!="valid"{return ports.Principal{},errors.New("invalid")};return ports.Principal{Tenant:"a",Subject:"first",Purpose:"verify"},nil}
func (adapter)Authorize(_ context.Context,p ports.Principal,a ports.Access)error{if p.Tenant!=a.Tenant||a.Resource==""{return errors.New("denied")};return nil}
func (adapter)Send(_ context.Context,m ports.NotificationRequest)error{if m.ID==""{return errors.New("missing receipt")};return nil}
func (adapter)Publish(_ context.Context,e ports.Event)error{if e.Version==""{return errors.New("missing contract")};return nil}
func (adapter)Put(_ context.Context,f ports.File)error{return nil}
func (adapter)Get(_ context.Context,k ports.FileKey)(ports.File,error){return ports.File{Key:k,Content:[]byte("document")},nil}
func (adapter)Delete(_ context.Context,k ports.FileKey)error{return nil}
`)
	write(t, "internal/integrations/provider_test.go", `package integrations
import("testing"; "kimepop.local/inventory/internal/application/ports")
func TestAdapters(t *testing.T){
 c:=t.Context()
 if _,err:=Authentication["sample"]().Authenticate(c,"unknown");err==nil{t.Fatal("invalid credential accepted")}
 p,err:=Authentication["sample"]().Authenticate(c,"valid");if err!=nil{t.Fatal(err)}
 if Authorization["sample"]().Authorize(c,p,ports.Access{Tenant:"b",Resource:"case"})==nil{t.Fatal("tenant")}
 if _,err:=Payment["sample"]().Charge(c,ports.Charge{ID:"receipt",Currency:"TZS",MinorUnits:130});err!=nil{t.Fatal(err)}
 if Notification["sample"]().Send(c,ports.NotificationRequest{ID:"event"})!=nil{t.Fatal("notify")}
 if Publisher["sample"]().Publish(c,ports.Event{Version:"v1"})!=nil{t.Fatal("publish")}
 store:=Storage["sample"]();key:=ports.FileKey{Tenant:"a",ID:"doc"}
 if store.Put(c,ports.File{Key:key})!=nil{t.Fatal("put")}
 f,err:=store.Get(c,key);if err!=nil||string(f.Content)!="document"||store.Delete(c,key)!=nil{t.Fatal("storage")}
}`)
	c := exec.Command("go", "test", "./internal/integrations")
	if data, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
	run(t, true, "extension", "disable", "sample")
	run(t, true, "generate")
	if strings.Contains(read(t, "internal/integrations/providers_gen.go"), "sample") {
		t.Fatal("disabled provider still registered")
	}
	run(t, true, "extension", "enable", "sample")
	run(t, true, "generate")
	mustContain(t, read(t, "internal/integrations/providers_gen.go"), "sample")
	run(t, true, "remove", "sample")
	run(t, false, "doctor")
	run(t, true, "g")
	if strings.Contains(read(t, "internal/integrations/providers_gen.go"), "sample") {
		t.Fatal("stale binding")
	}
}

func TestBindSignedModules(t *testing.T) {
	packs := map[string]string{}
	for _, name := range []string{"inspection", "district"} {
		packs[name] = read(t, "../../examples/extensions/"+name+".json")
	}
	startProject(t)
	pub, key, _ := ed25519.GenerateKey(nil)
	trusted, _ := json.Marshal(map[string][]byte{"publisher": pub})
	t.Setenv("KIMEPOP_EXTENSION_KEYS", string(trusted))
	for _, name := range []string{"inspection", "district"} {
		raw := []byte(packs[name])
		b, _ := json.Marshal(extensionBundle{"publisher", raw, ed25519.Sign(key, append([]byte("kimepop-extension-v1\x00"), raw...))})
		write(t, name+".json", string(b))
		run(t, true, "add", name+".json")
		run(t, true, "extension", "bind", name, name, "--dry-run")
		if _, err := os.Stat("internal/modules/" + name); !os.IsNotExist(err) {
			t.Fatal("preview wrote module")
		}
		run(t, true, "extension", "bind", name, name)
		run(t, false, "extension", "bind", name, name)
		run(t, false, "remove", name)
		mustContain(t, read(t, "internal/modules/"+name+"/"+name+".spec.json"), "extension:"+name)
	}
	run(t, true, "generate")
	run(t, true, "doctor")
}

func TestCompatibleExtensionEvolution(t *testing.T) {
	startProject(t)
	pub, key, _ := ed25519.GenerateKey(nil)
	trust, _ := json.Marshal(map[string][]byte{"publisher": pub})
	t.Setenv("KIMEPOP_EXTENSION_KEYS", string(trust))
	bundle := func(version, fields string) {
		raw := []byte(`{"name":"review","version":"` + version + `","minimum":"v0.1.0","maximum":"v1.0.0","description":"Review pack","fragment":{"fields":` + fields + `}}`)
		packet := extensionBundle{"publisher", raw, ed25519.Sign(key, append([]byte("kimepop-extension-v1\x00"), raw...))}
		write(t, "pack.json", string(pretty(packet)))
	}
	bundle("v1.0.0", `{"site":"string!"}`)
	run(t, true, "add", "pack.json")
	run(t, true, "extension", "bind", "review", "inspection")
	before := read(t, extensionLock)
	for _, bad := range []string{`{}`, `{"site":"integer"}`, `{"site":"string!","note":"string!"}`, `{"site":"string!","note":"uuid"}`, `{"site":"string!","_id":"string"}`} {
		bundle("v1.1.0", bad)
		run(t, false, "extension", "upgrade", "pack.json")
		if read(t, extensionLock) != before {
			t.Fatal("incompatible change replaced a pin")
		}
	}
	bundle("v1.1.0", `{"site":"string!","note":"text"}`)
	run(t, true, "extension", "upgrade", "pack.json", "--dry-run")
	if read(t, extensionLock) != before {
		t.Fatal("preview wrote the lock")
	}
	run(t, true, "extension", "upgrade", "pack.json")
	run(t, true, "generate")
	mustContain(t, read(t, "internal/modules/openapi.json"), "note")
	run(t, false, "remove", "review")
	run(t, false, "extension", "disable", "review")
}
