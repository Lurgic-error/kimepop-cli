package gui

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWorkspaceScale(t *testing.T) {
	for _, runtime := range []string{"go", "node"} {
		for _, count := range []int{11, 37, 48} {
			t.Run(fmt.Sprintf("%s/%d", runtime, count), func(t *testing.T) {
				var modules, profiles []map[string]string
				for i := 0; i < 122; i++ {
					m := map[string]string{"name": fmt.Sprintf("item%d", i), "fields": "label:string!"}
					if i%count != 0 {
						m["service"] = fmt.Sprintf("domain-%d", i%count)
					}
					modules = append(modules, m)
				}
				for i := 1; i < count; i++ {
					profiles = append(profiles, map[string]string{"name": fmt.Sprintf("domain-%d", i), "runtime": runtime, "database": "sqlite"})
				}
				raw, err := json.Marshal(map[string]any{"name": "catalog", "runtime": runtime, "database": "sqlite", "modules": modules, "serviceProfiles": profiles, "iam": "standalone"})
				if err != nil {
					t.Fatal(err)
				}
				var d design
				if err := json.Unmarshal(raw, &d); err != nil {
					t.Fatal(err)
				}
				if !d.valid() {
					t.Fatal("valid large design was rejected")
				}
				services, err := d.services()
				if err != nil || len(services) != count+1 || services[count].Name != "identity" {
					t.Fatalf("incorrect issuer or services: %d, %v", len(services), err)
				}
				assigned := 0
				for _, s := range services {
					assigned += len(s.Modules)
				}
				if assigned != len(modules) {
					t.Fatalf("only %d modules assigned", assigned)
				}
				d.Modules[121].Name = d.Modules[0].Name
				if d.valid() {
					t.Fatal("accepted duplicate at end of large design")
				}
			})
		}
	}
}

func TestWorkspaceSourceBudget(t *testing.T) {
	var used int64
	for i := 0; i < 65536; i++ {
		if err := chargeSource(&used, "item", 1); err != nil {
			t.Fatalf("file %d: %v", i, err)
		}
	}
	if err := chargeSource(&used, "large", (16<<20)+1); err == nil {
		t.Fatal("individual file guard missing")
	}
	used = 0
	for i := 0; i < 15; i++ {
		if err := chargeSource(&used, "ok", 16<<20); err != nil {
			t.Fatal(err)
		}
	}
	if err := chargeSource(&used, "overflow", 16<<20); err == nil {
		t.Fatal("directory metadata was not charged")
	}
}

func TestWorkspaceRequestBudget(t *testing.T) {
	const host = "127.0.0.1:4353"
	serve := handler(host)
	for _, tc := range []struct{ size, want int }{
		// The canceled context prevents launching a process. A valid design reaches
		// generation (422), rather than failing the old 256 KiB decoder (400).
		{300000, http.StatusUnprocessableEntity},
		{(16 << 20) + 1, http.StatusRequestEntityTooLarge},
	} {
		body := append([]byte(`{"name":"catalog","runtime":"go","database":"sqlite","modules":[]}`), bytes.Repeat([]byte(" "), tc.size)...)
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		req := httptest.NewRequestWithContext(ctx, "POST", "http://"+host+"/generate", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://"+host)
		res := httptest.NewRecorder()
		serve.ServeHTTP(res, req)
		if res.Code != tc.want {
			t.Fatalf("request of %d bytes got HTTP %d, want %d", len(body), res.Code, tc.want)
		}
	}
}
