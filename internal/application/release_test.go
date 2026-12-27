package application

import (
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"testing"
	"time"
)

func TestReleaseBounds(t *testing.T) {
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	var m Module
	m.ID = "caseId"
	m.Release = &schema.FileRelease{Field: "proof", Version: 1, Granted: "issued", Minutes: 1440}
	m.WorkflowPolicy = &schema.WorkflowPolicy{Version: 1}
	row := Record{"createdBy": Record{"userId": "owner"}, "status": "issued", "caseId": "record", "proof": Record{"fileId": "proof", "sha256": "original"}}
	row["metadata"] = Record{"workflow": policyHistory{EnteredAt: now, Release: releaseDigest(m, row), Fingerprint: workflowDigest(m.WorkflowPolicy)}}
	req := Request{Actor: Record{"userId": "owner"}, Attachment: Attachment{Info: FileInfo{ID: "proof"}}, Module: m}
	if !releaseAllowed(req, row, now) || releaseAllowed(req, row, now.Add(-time.Second)) || releaseAllowed(req, row, now.Add(24*time.Hour)) {
		t.Fatal("expiry must be exclusive")
	}
	req.Actor["principalType"] = "service"
	if releaseAllowed(req, row, now) {
		t.Fatal("machine received creator grant")
	}
	delete(req.Actor, "principalType")
	row["proof"].(Record)["sha256"] = "modified"
	if releaseAllowed(req, row, now) {
		t.Fatal("document was substituted")
	}
}
