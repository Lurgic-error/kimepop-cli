package integration

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Link is a versioned declaration, never a credential or a network address.
// Both ends use the same contract to validate the signed principal, event
// scope and exact allowed shape of the receiving operation.
type Link struct {
	ID                string    `json:"id"`
	Version           int       `json:"version"`
	Enabled           bool      `json:"enabled"`
	Source            string    `json:"source"`
	SourceModule      string    `json:"sourceModule"`
	Trigger           string    `json:"trigger"`
	Target            string    `json:"target"`
	TargetModule      string    `json:"targetModule"`
	Protocol          string    `json:"protocol"`
	Method            string    `json:"method"`
	Path              string    `json:"path"`
	Permission        string    `json:"permission"`
	Tenant            string    `json:"tenant"`
	Organization      string    `json:"organization"`
	Topic             string    `json:"topic"`
	Mappings          []Mapping `json:"mappings"`
	TimeoutMS         int       `json:"timeoutMs"`
	Retries           int       `json:"retries"`
	BackoffMS         int       `json:"backoffMs"`
	BreakerThreshold  int       `json:"breakerThreshold"`
	CooldownMS        int       `json:"cooldownMs"`
	ExternalWebhook   bool      `json:"externalWebhook,omitempty"`
	Synchronize       bool      `json:"synchronize,omitempty"`
	Ordered           bool      `json:"ordered,omitempty"`
	AuditReceipts     bool      `json:"auditReceipts,omitempty"`
	ClientCredentials bool      `json:"clientCredentials,omitempty"`
	Compensates       string    `json:"compensates,omitempty"`
	AfterDelivery     string    `json:"afterDelivery,omitempty"`
	Transition        []string  `json:"transition,omitempty"`
	DeliverAt         string    `json:"deliverAt,omitempty"`
	ReceiptField      string    `json:"receiptField,omitempty"`
}

type Mapping struct {
	From      string `json:"from"`
	To        string `json:"to"`
	Type      string `json:"type"`
	Transform string `json:"transform"`
	Required  bool   `json:"required"`
}

type Contracts struct {
	Version      int    `json:"version"`
	Service      string `json:"service"`
	Integrations []Link `json:"integrations"`
}

var (
	serviceKey     = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,127}$`)
	publicField    = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,127}$`)
	forbiddenField = regexp.MustCompile(`(?i)(password|passphrase|secret|token|keymaterial|credential|privatekey|apikey|verifier|^otp$|^authorization$|^cookie$|^permissions?$|^userroles?$|^prototype$|^constructor$|^createdby$|^updatedby$|^archivedby$|^deletedby$)`)
	scopeKey       = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
	collectionPath = regexp.MustCompile(`^/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)+$`)
	permissionName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_.-]*(?::[a-zA-Z0-9_.-]+)*:create$`)
	managedModule  = regexp.MustCompile(`(?i)^(iam|users?|roles?|auth|sessions?|admins?)$`)
	ErrInvalidLink = errors.New("invalid integration contract")
)

func (l Link) Env() string {
	prefix := "KIMEPOP_LINK_"
	if l.ExternalWebhook {
		prefix = "KIMEPOP_EXTERNAL_"
	}
	return prefix + strings.ToUpper(strings.ReplaceAll(l.ID, "-", "_"))
}
func (l Link) Principal() string { return "service:" + l.Source + ":" + l.ID }
func (l Link) Allows(tenant, org string) bool {
	if tenant == "" {
		tenant = "default"
	}
	return (tenant == l.Tenant || tenant == "default" && l.Tenant == "") && org == l.Organization
}

func (m Mapping) Kind() string {
	switch m.Type {
	case "integer", "number", "boolean":
		return m.Type
	case "string", "text", "email", "url", "uuid", "date", "datetime", "timestamp", "phone", "country", "time", "ref":
		return "string"
	}
	return ""
}

var parentPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,127}@[1-9][0-9]{0,9}$`)
var slotPattern = regexp.MustCompile(`^(minute|hour|([01][0-9]|2[0-3]):[0-5][0-9])$`)

// FirstSlot returns the next UTC boundary for a validated schedule. Only
// the first attempt waits for a slot. Retries keep their ordinary backoff.
func (l Link) FirstSlot(now time.Time) int64 {
	now = now.UTC()
	switch l.DeliverAt {
	case "":
		return 0
	case "minute":
		return now.Truncate(time.Minute).Add(time.Minute).UnixMilli()
	case "hour":
		return now.Truncate(time.Hour).Add(time.Hour).UnixMilli()
	}
	clock, _ := time.Parse("15:04", l.DeliverAt)
	next := time.Date(now.Year(), now.Month(), now.Day(), clock.Hour(), clock.Minute(), 0, 0, time.UTC)
	if !next.After(now) {
		next = next.AddDate(0, 0, 1)
	}
	return next.UnixMilli()
}

func checkLink(l Link) error {
	invalid := func(detail string) error { return fmt.Errorf("%w: %s", ErrInvalidLink, detail) }
	if !serviceKey.MatchString(l.ID) || l.Version < 1 || l.Version > 2147483647 {
		return invalid("expected a unique name and positive version")
	}
	if !serviceKey.MatchString(l.Source) || !serviceKey.MatchString(l.Target) || l.Source == l.Target {
		return invalid("select two different services")
	}
	if len(l.TargetModule) > 127 {
		return invalid("check target path")
	}
	for _, key := range append(strings.Split(l.SourceModule, "/"), strings.Split(l.TargetModule, "/")...) {
		if !serviceKey.MatchString(key) || managedModule.MatchString(key) {
			return invalid("choose a business module")
		}
	}
	name, custom := strings.CutPrefix(l.Trigger, "action:")
	if !(custom && serviceKey.MatchString(name)) && !slices.Contains([]string{"create", "update", "archive", "restore", "delete", "changeStatus"}, l.Trigger) ||
		!slices.Contains([]string{"rest", "event", "webhook", "queue"}, l.Protocol) || l.Method != "POST" || len(l.Path) > 512 || !collectionPath.MatchString(l.Path) ||
		!permissionName.MatchString(l.Permission) || len(l.Permission) > 192 {
		return invalid("expected a create permission and collection POST route")
	}
	if l.ReceiptField != "" && (l.Protocol != "rest" || !publicField.MatchString(l.ReceiptField) || len(l.ReceiptField) > 63 || forbiddenField.MatchString(strings.ReplaceAll(l.ReceiptField, "_", "")) || slices.Contains([]string{"status", "duplicate", "success"}, strings.ToLower(l.ReceiptField))) {
		return invalid("choose a public receipt field for the REST response")
	}
	if edge := l.Transition; edge != nil && (l.Trigger != "changeStatus" || len(edge) != 2 || edge[0] == edge[1] || !serviceKey.MatchString(edge[0]) || !serviceKey.MatchString(edge[1])) {
		return invalid("choose a source status transition")
	}
	if l.Compensates != "" && (l.Transition == nil || !parentPattern.MatchString(l.Compensates)) {
		return ErrInvalidLink
	}
	if l.AfterDelivery != "" && (l.Trigger != "create" || l.Protocol == "rest" || !parentPattern.MatchString(l.AfterDelivery)) {
		return ErrInvalidLink
	}
	if l.DeliverAt != "" && (l.Protocol == "rest" || !slotPattern.MatchString(l.DeliverAt)) {
		return invalid("choose a minute, hour or daily UTC time for events and webhooks")
	}
	if l.ExternalWebhook && l.Protocol != "webhook" {
		return ErrInvalidLink
	}
	if l.Synchronize && (!l.Ordered || l.Trigger != "create" || l.AfterDelivery != "") {
		return ErrInvalidLink
	}
	if l.Ordered && l.Protocol != "event" {
		return invalid("ordering requires an event")
	}
	if l.Topic == "" && (l.Protocol == "event" || l.Protocol == "queue") || l.Topic != "" && !scopeKey.MatchString(l.Topic) ||
		l.Tenant != "" && !scopeKey.MatchString(l.Tenant) || l.Organization != "" && !scopeKey.MatchString(l.Organization) {
		return invalid("check the topic, tenant and organization")
	}
	if l.TimeoutMS < 50 || l.TimeoutMS > 60000 || l.Retries < 0 || l.Retries > 10 || l.BackoffMS < 10 || l.BackoffMS > 60000 || l.BreakerThreshold < 1 || l.BreakerThreshold > 1000 || l.CooldownMS < 100 || l.CooldownMS > 3600000 {
		return invalid("check timeout, retry and circuit breaker limits")
	}
	if len(l.Mappings) == 0 || len(l.Mappings) > 256 {
		return invalid("include one to 256 public fields")
	}
	seen := map[string]bool{}
	for _, m := range l.Mappings {
		for _, key := range []string{m.From, m.To} {
			if !publicField.MatchString(key) || forbiddenField.MatchString(strings.ReplaceAll(key, "_", "")) {
				return invalid("choose public field names")
			}
		}
		target := strings.ToLower(m.To)
		if l.Synchronize && (target == "sourcestream" || target == "sourcesequence") {
			return ErrInvalidLink
		}
		if seen[target] || m.Kind() == "" || m.Transform != "copy" && (m.Kind() != "string" || !slices.Contains([]string{"lowercase", "uppercase", "trim"}, m.Transform)) {
			return invalid("check mapping types, transforms and duplicate destinations")
		}
		seen[target] = true
	}
	return nil
}

// ParseContracts is also used by the generator. Check exact JSON keys to
// reject case aliases, unknown configuration and accidentally pasted secrets.
func ParseContracts(raw []byte) (Contracts, error) {
	var cfg Contracts
	if !json.Valid(raw) {
		return cfg, ErrInvalidLink
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || len(fields) != 3 || fields["version"] == nil || fields["service"] == nil || fields["integrations"] == nil {
		return cfg, ErrInvalidLink
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&cfg) != nil || cfg.Version != 1 || !serviceKey.MatchString(cfg.Service) || cfg.Integrations == nil {
		return cfg, ErrInvalidLink
	}
	var keys []map[string]json.RawMessage
	if json.Unmarshal(fields["integrations"], &keys) != nil {
		return cfg, ErrInvalidLink
	}
	seen := map[string]bool{}
	queues := map[string]bool{}
	for i, l := range cfg.Integrations {
		if l.Protocol == "queue" {
			name := l.Source + "/" + l.Topic
			if queues[name] {
				return cfg, ErrInvalidLink
			}
			queues[name] = true
		}
		var mappings []map[string]json.RawMessage
		if json.Unmarshal(keys[i]["mappings"], &mappings) != nil {
			return cfg, ErrInvalidLink
		}
		for k, v := range keys[i] {
			if !slices.Contains([]string{"id", "enabled", "version", "source", "sourceModule", "target", "targetModule", "permission", "trigger", "protocol", "method", "path", "topic", "tenant", "organization", "mappings", "timeoutMs", "retries", "backoffMs", "breakerThreshold", "cooldownMs", "ordered", "receiptField", "deliverAt", "transition", "auditReceipts", "clientCredentials", "afterDelivery", "compensates", "synchronize", "externalWebhook"}, k) || string(v) == "null" {
				return cfg, ErrInvalidLink
			}
		}
		for j, fields := range mappings {
			for k, v := range fields {
				if !slices.Contains([]string{"from", "to", "type", "transform", "required"}, k) || string(v) == "null" {
					return cfg, ErrInvalidLink
				}
			}
			if fields["transform"] == nil {
				l.Mappings[j].Transform = "copy"
			}
		}
		if keys[i]["externalWebhook"] != nil && !l.ExternalWebhook || keys[i]["synchronize"] != nil && !l.Synchronize || keys[i]["compensates"] != nil && l.Compensates == "" || keys[i]["afterDelivery"] != nil && l.AfterDelivery == "" || keys[i]["clientCredentials"] != nil && !l.ClientCredentials || keys[i]["auditReceipts"] != nil && !l.AuditReceipts || keys[i]["deliverAt"] != nil && l.DeliverAt == "" || keys[i]["receiptField"] != nil && l.ReceiptField == "" || keys[i]["ordered"] != nil && !l.Ordered {
			return cfg, ErrInvalidLink
		}
		if keys[i]["timeoutMs"] == nil {
			l.TimeoutMS = 3000
		}
		if keys[i]["backoffMs"] == nil {
			l.BackoffMS = 100
		}
		if keys[i]["retries"] == nil {
			l.Retries = 2
		}
		if keys[i]["breakerThreshold"] == nil {
			l.BreakerThreshold = 5
		}
		if keys[i]["cooldownMs"] == nil {
			l.CooldownMS = 30000
		}
		if err := checkLink(l); err != nil {
			return cfg, fmt.Errorf("integration %d: %w", i+1, err)
		}
		unique := strings.ToUpper(strings.ReplaceAll(l.ID, "-", "_"))
		if seen[unique] {
			return cfg, fmt.Errorf("%w: duplicate integration environment name", ErrInvalidLink)
		}
		seen[unique] = true
		cfg.Integrations[i] = l
	}
	// Only the intermediate owner holds both contracts. A receiver
	// needs no access to the earlier service's private definition.
	bindings := map[string]Link{}
	for _, l := range cfg.Integrations {
		bindings[l.Reference()] = l
	}
	actions := map[string]bool{}
	for _, l := range cfg.Integrations {
		if l.Compensates != "" {
			first, ok := bindings[l.Compensates]
			if !ok || actions[l.Compensates] || first.Compensates != "" || first.ExternalWebhook != l.ExternalWebhook || first.Source != l.Source || first.Target != l.Target ||
				first.SourceModule != l.SourceModule || first.Transition == nil || first.Transition[0] != l.Transition[1] ||
				!first.Allows(l.Tenant, l.Organization) || l.Enabled && !first.Enabled || !slices.Equal(first.Mappings, l.Mappings) {
				return cfg, ErrInvalidLink
			}
			actions[l.Compensates] = true
		}
		if l.AfterDelivery == "" || l.Source != cfg.Service {
			continue
		}
		before, ok := bindings[l.AfterDelivery]
		if !ok || before.ExternalWebhook || before.AfterDelivery != "" || before.Target != l.Source || before.TargetModule != l.SourceModule || l.Enabled && !before.Enabled ||
			!before.Allows(l.Tenant, l.Organization) {
			return cfg, ErrInvalidLink
		}
	}
	return cfg, nil
}

func (l Link) Reference() string { return fmt.Sprintf("%s@%d", l.ID, l.Version) }
