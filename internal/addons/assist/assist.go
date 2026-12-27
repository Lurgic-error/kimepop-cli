// Package assist creates cited drafts. It cannot execute a service command.
package assist

import (
	"context"
	"crypto/rand"
	"errors"
	"maps"
	"math"
	"slices"
	"sync"
	"time"
)

var errDenied = errors.New("assistance unavailable")

type Document struct {
	ID, Tenant, Text string
	Sensitive        bool
	Vector           []float64
}
type Prompt struct {
	Task, Version, Question string
	Sources                 []Document
}
type Result struct {
	Text      string
	Fields    map[string]string
	Citations []string
	Tokens    int
}
type Provider interface {
	Generate(context.Context, Prompt) (Result, error)
}
type Local func(context.Context, Prompt) (Result, error)

func (fn Local) Generate(ctx context.Context, p Prompt) (Result, error) { return fn(ctx, p) }

type Index interface {
	Search(string, []float64) []Document
}
type Memory struct {
	mu   sync.RWMutex
	docs []Document
}

func similarity(x, y []float64) float64 {
	if len(x) != len(y) || len(x) == 0 {
		return 0
	}
	var a, b, c float64
	for i, xv := range x {
		a += xv * xv
		b += y[i] * y[i]
		c += xv * y[i]
	}
	if a == 0 || b == 0 {
		return 0
	}
	return c / math.Sqrt(a*b)
}
func (m *Memory) Put(d Document) error {
	if d.Tenant == "" || d.ID == "" || d.Sensitive || len(d.Text) > 8192 || d.Text == "" || !(similarity(d.Vector, d.Vector) > 0) {
		return errDenied
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	d.Vector = slices.Clone(d.Vector)
	for i, v := range m.docs {
		if v.ID == d.ID && v.Tenant == d.Tenant {
			m.docs[i] = d
			return nil
		}
	}
	m.docs = append(m.docs, d)
	return nil
}
func (m *Memory) Search(tenant string, v []float64) []Document {
	m.mu.RLock()
	defer m.mu.RUnlock()
	var docs []Document
	for _, d := range m.docs {
		if d.Tenant == tenant && !d.Sensitive && similarity(v, d.Vector) > 0 {
			d.Vector = slices.Clone(d.Vector)
			docs = append(docs, d)
		}
	}
	slices.SortStableFunc(docs, func(a, b Document) int {
		x, y := similarity(v, a.Vector), similarity(v, b.Vector)
		if x > y {
			return -1
		}
		if x < y {
			return 1
		}
		return 0
	})
	return docs
}

type Activity struct {
	ID, Tenant, User, Task, Version, Action string
	Tokens                                  int
	At                                      time.Time
}
type proposal struct {
	source Activity
	result Result
}
type Service struct {
	Model Provider
	Index Index
	// Allowed must close over a trusted tenant-bound authorization context.
	Allowed func(user, doc string) bool
	mu      sync.Mutex
	queue   map[string]proposal
	audit   []Activity
}

type Embed func(context.Context, string) ([]float64, error)

func (s *Service) Ask(ctx context.Context, user, tenant, version, question string, sensitive bool, embed Embed) (string, error) {
	if question == "" || len(question) > 4096 || sensitive || embed == nil || user == "" || tenant == "" || version == "" {
		return "", errDenied
	}
	v, err := embed(ctx, question)
	if err != nil {
		return "", errDenied
	}
	return s.suggest(ctx, user, tenant, "answer", version, question, v)
}
func (s *Service) Suggest(ctx context.Context, user, tenant, task, version string, v []float64) (string, error) {
	return s.suggest(ctx, user, tenant, task, version, "", v)
}
func (s *Service) suggest(ctx context.Context, user, tenant, task, version, question string, v []float64) (string, error) {
	if user == "" || tenant == "" || version == "" || s.Index == nil || s.Model == nil || s.Allowed == nil || !slices.Contains([]string{"summarize", "classify", "extract", "correspond", "search", "answer"}, task) {
		return "", errDenied
	}
	p := Prompt{Task: task, Version: version, Question: question}
	ids := map[string]bool{}
	for _, doc := range s.Index.Search(tenant, v) {
		if doc.Tenant != tenant || doc.Sensitive || doc.ID == "" || len(doc.Text) > 8192 || !s.Allowed(user, doc.ID) {
			continue
		}
		doc.Vector = nil
		p.Sources = append(p.Sources, doc)
		ids[doc.ID] = true
		if len(p.Sources) == 5 {
			break
		}
	}
	if len(ids) == 0 {
		return "", errDenied
	}
	result, err := s.Model.Generate(ctx, p)
	if err != nil || ctx.Err() != nil || len(result.Citations) == 0 || result.Tokens < 0 || result.Tokens > 1000000 || len(result.Text) > 65536 {
		return "", errDenied
	}
	for _, id := range result.Citations {
		if !ids[id] {
			return "", errDenied
		}
	}
	result.Citations = slices.Clone(result.Citations)
	result.Fields = maps.Clone(result.Fields)
	a := Activity{rand.Text(), tenant, user, task, version, "proposed", result.Tokens, time.Now().UTC()}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.queue == nil {
		s.queue = map[string]proposal{}
	}
	s.queue[a.ID] = proposal{a, result}
	s.audit = append(s.audit, a)
	return a.ID, nil
}
func (s *Service) ReviewFor(tenant, id, reviewer string) (Result, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.queue[id]
	if !ok || tenant != p.source.Tenant || reviewer == "" || p.source.User == reviewer || s.Allowed == nil {
		return Result{}, errDenied
	}
	for _, doc := range p.result.Citations {
		if !s.Allowed(reviewer, doc) {
			return Result{}, errDenied
		}
	}
	r := p.result
	r.Fields = maps.Clone(r.Fields)
	r.Citations = slices.Clone(r.Citations)
	return r, nil
}
func (s *Service) Approve(tenant, id, reviewer string) (Result, error) {
	draft, err := s.ReviewFor(tenant, id, reviewer)
	if err != nil {
		return Result{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.queue[id]
	if !ok {
		return Result{}, errDenied
	}
	a := p.source
	a.User = reviewer
	a.Action = "reviewed"
	a.At = time.Now().UTC()
	a.Tokens = 0
	s.audit = append(s.audit, a)
	delete(s.queue, id)
	return draft, nil
}
func (s *Service) Audit() []Activity { s.mu.Lock(); defer s.mu.Unlock(); return slices.Clone(s.audit) }
func (s *Service) Usage() int {
	total := 0
	for _, e := range s.Audit() {
		total += e.Tokens
	}
	return total
}
