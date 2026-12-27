package core

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type WebhookInbox interface {
	EnterpriseScope(tenant, service string) bool
	Consume(context.Context, string, string, func(app.Tx) error) error
}

// NewWebhookHandler consumes a signed v1 notification on a dedicated path.
// The key and producer are trusted configuration, never chosen by the sender.
// The callback must use the supplied transaction and avoid external side effects.
func NewWebhookHandler(db WebhookInbox, tenant, service, producer string, key []byte, handle func(app.Tx, app.Message) error) (http.Handler, error) {
	if db == nil || handle == nil || len(key) < 32 || producer == "" || len(producer) > 128 || strings.ContainsAny(producer, "\r\n") || tenant == "" || service == "" || !db.EnterpriseScope(tenant, service) {
		return nil, errors.New("invalid webhook configuration")
	}
	secret := bytes.Clone(key)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			w.WriteHeader(405)
			return
		}
		stamp := r.Header.Get("X-Webhook-Timestamp")
		ts, err := strconv.ParseInt(stamp, 10, 64)
		now := time.Now().Unix()
		if err != nil || ts < now-300 || ts > now+300 || len(r.Header.Values("X-Webhook-Timestamp")) != 1 || len(r.Header.Values("X-Webhook-Signature")) != 1 {
			w.WriteHeader(401)
			return
		}
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 65536))
		if err != nil {
			w.WriteHeader(413)
			return
		}
		mac := hmac.New(sha256.New, secret)
		fmt.Fprintf(mac, "%s\n%s\n%s\n", stamp, producer, r.RequestURI)
		mac.Write(raw)
		signature, err := hex.DecodeString(r.Header.Get("X-Webhook-Signature"))
		if err != nil || !hmac.Equal(mac.Sum(nil), signature) {
			w.WriteHeader(401)
			return
		}
		var m app.Message
		d := json.NewDecoder(bytes.NewReader(raw))
		d.DisallowUnknownFields()
		if schema.CheckJSON(raw) != nil || d.Decode(&m) != nil || m.SchemaVersion != 1 || strings.TrimSpace(m.EventID) == "" || len(m.EventID) > 128 || strings.TrimSpace(m.Name) == "" || len(m.Name) > 128 || len(m.CorrelationID) > 128 {
			w.WriteHeader(400)
			return
		}
		if m.TenantID != tenant {
			w.WriteHeader(403)
			return
		}
		if err = db.Consume(r.Context(), "webhook:"+producer, m.EventID, func(tx app.Tx) error { return handle(tx, m) }); err != nil {
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(204)
	}), nil
}
