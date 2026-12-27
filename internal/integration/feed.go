package integration

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Feed sends invalidation references, never private row bodies. The service
// must authorize the underlying read separately on every refresh.
type Audience struct{ Tenant, User, Channel string }

func (a Audience) valid() bool {
	return name.MatchString(a.Tenant) && name.MatchString(a.User) && slices.Contains([]string{"jobs", "workflows", "notifications", "dashboard", "records"}, a.Channel)
}

type Update struct{ ID, Reference string }
type inbox struct {
	updates []Update
	signal  chan struct{}
	clients int
}
type Feed struct {
	mu              sync.Mutex
	queues          map[Audience]*inbox
	capacity, quota int
	heartbeat       time.Duration
}

func NewFeed(capacity, quota int, heartbeat time.Duration) *Feed {
	return &Feed{queues: make(map[Audience]*inbox), capacity: capacity, quota: quota, heartbeat: heartbeat}
}
func (f *Feed) queue(a Audience) (*inbox, error) {
	if !a.valid() || f.capacity <= 0 || f.capacity > 1024 || f.quota <= 0 || f.heartbeat < 10*time.Millisecond {
		return nil, errState
	}
	if q := f.queues[a]; q != nil {
		return q, nil
	}
	if len(f.queues) >= 4096 {
		for k, q := range f.queues {
			if q.clients == 0 {
				delete(f.queues, k)
				break
			}
		}
		if len(f.queues) >= 4096 {
			return nil, ErrBusy
		}
	}
	q := &inbox{signal: make(chan struct{})}
	f.queues[a] = q
	return q, nil
}
func (f *Feed) Publish(a Audience, id, ref string) error {
	if !name.MatchString(id) || !name.MatchString(ref) {
		return errState
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	q, err := f.queue(a)
	if err != nil {
		return err
	}
	for _, event := range q.updates {
		if event.ID == id {
			if event.Reference == ref {
				return nil
			}
			return ErrConflict
		}
	}
	if len(q.updates) >= f.capacity {
		q.updates = slices.Delete(q.updates, 0, 1)
	}
	q.updates = append(q.updates, Update{id, ref})
	close(q.signal)
	q.signal = make(chan struct{})
	return nil
}
func (f *Feed) read(q *inbox, cursor string) ([]Update, <-chan struct{}, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	start := 0
	if cursor != "" {
		start = 1 + slices.IndexFunc(q.updates, func(e Update) bool { return e.ID == cursor })
		if start == 0 {
			return nil, nil, ErrConflict
		}
	}
	return slices.Clone(q.updates[start:]), q.signal, nil
}

func (f *Feed) Handler(auth func(*http.Request) (Audience, error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		if r.Method != "GET" || auth == nil {
			w.WriteHeader(403)
			return
		}
		a, err := auth(r)
		if err != nil || !a.valid() || r.URL.Path != "/events/"+a.Channel {
			w.WriteHeader(403)
			return
		}
		f.mu.Lock()
		q, err := f.queue(a)
		if err != nil || q.clients >= f.quota {
			f.mu.Unlock()
			w.WriteHeader(429)
			return
		}
		q.clients++
		f.mu.Unlock()
		defer func() { f.mu.Lock(); q.clients--; f.mu.Unlock() }()
		cursor := r.Header.Get("Last-Event-ID")
		if cursor == "" {
			cursor = r.URL.Query().Get("after")
		}
		batch, signal, err := f.read(q, cursor)
		if err != nil {
			w.WriteHeader(409)
			return
		}
		ctx := r.Context()
		var socket *websocket.Conn
		control := http.NewResponseController(w)
		if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			socket, err = websocket.Accept(w, r, nil)
			if err != nil {
				return
			}
			defer socket.CloseNow()
			ctx = socket.CloseRead(ctx)
		} else {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			if control.Flush() != nil {
				return
			}
		}
		permitted := func() bool { current, err := auth(r); return err == nil && current == a }
		send := func(event *Update) error {
			if !permitted() {
				return errState
			}
			if socket != nil {
				op, cancel := context.WithTimeout(ctx, 5*time.Second)
				defer cancel()
				if event == nil {
					return socket.Ping(op)
				}
				b, err := json.Marshal(event)
				if err != nil {
					return err
				}
				return socket.Write(op, websocket.MessageText, b)
			}
			_ = control.SetWriteDeadline(time.Now().Add(5 * time.Second))
			var err error
			if event == nil {
				_, err = fmt.Fprint(w, ": ping\n\n")
			} else {
				_, err = fmt.Fprintf(w, "id: %s\nevent: %s\ndata: %s\n\n", event.ID, a.Channel, event.Reference)
			}
			if err != nil {
				return err
			}
			err = control.Flush()
			_ = control.SetWriteDeadline(time.Time{})
			return err
		}
		ticks := time.NewTicker(f.heartbeat)
		defer ticks.Stop()
		for {
			for _, e := range batch {
				if send(&e) != nil {
					return
				}
				cursor = e.ID
			}
			select {
			case <-ctx.Done():
				return
			case <-signal:
			case <-ticks.C:
				if send(nil) != nil {
					return
				}
			}
			batch, signal, err = f.read(q, cursor)
			if err != nil {
				return
			}
		}
	})
}

// Accept receives a validated event from the trusted feed topic. Give each
// replica its own consumer group for fan-out to that replica's connections.
func (f *Feed) Accept(e Event) error {
	var payload struct{ User, Channel, Reference string }
	if e.Type != "feed.updated.v1" || json.Unmarshal(e.Data, &payload) != nil || payload.User != e.Key {
		return errState
	}
	return f.Publish(Audience{Tenant: e.Tenant, User: payload.User, Channel: payload.Channel}, e.ID, payload.Reference)
}
