package jobs

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"
)

// The job token stays inside the dedicated queue. Each request is bound
// to the current lease and one exact record revision.
func (l Lease) ExpiryStamp(record string, revision int) string {
	b, err := json.Marshal([]any{"kimepop-expiry-v1", l.ID, record, revision})
	if err != nil || l.Token == "" || record == "" || revision < 1 {
		return ""
	}
	h := hmac.New(sha256.New, []byte(l.Token))
	h.Write(b)
	return hex.EncodeToString(h.Sum(nil))
}

func (s State) AllowsExpiry(id, scope, record string, revision int, stamp string) bool {
	if s.ID != id || s.Kind != "deadlines" || s.Status != "running" || s.Token == "" ||
		!s.Until.After(time.Now()) || s.Expiry != scope || scope == "" || len(stamp) != 64 {
		return false
	}
	expected := Lease{ID: id, Token: s.Token}.ExpiryStamp(record, revision)
	return hmac.Equal([]byte(expected), []byte(stamp))
}
