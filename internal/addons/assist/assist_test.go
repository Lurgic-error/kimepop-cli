package assist

import (
	"context"
	"strings"
	"testing"
)

type model struct{ calls int }

func (m *model) Generate(_ context.Context, p Prompt) (Result, error) {
	m.calls++
	if p.Version != "v1" || len(p.Sources) != 1 || p.Sources[0].ID != "a" || strings.Contains(p.Sources[0].Text, "private") {
		panic("unsafe prompt")
	}
	return Result{Text: "draft", Fields: map[string]string{"code": "a"}, Citations: []string{"a"}, Tokens: 4}, nil
}
func TestReviewedAssistance(t *testing.T) {
	var index Memory
	if index.Put(Document{"a", "tenant", "safe text", false, []float64{1, 0}}) != nil {
		t.Fatal("index")
	}
	if index.Put(Document{"secret", "tenant", "private", true, []float64{1, 0}}) == nil {
		t.Fatal("sensitive data indexed")
	}
	index.Put(Document{"other", "elsewhere", "private", false, []float64{1, 0}})
	m := &model{}
	s := Service{Model: m, Index: &index, Allowed: func(user, doc string) bool { return (user == "writer" || user == "reviewer") && doc == "a" }}
	for _, task := range []string{"summarize", "classify", "extract", "correspond", "search", "answer"} {
		id, err := s.Suggest(t.Context(), "writer", "tenant", task, "v1", []float64{1, 0})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = s.Approve("tenant", id, "writer"); err == nil {
			t.Fatal("self approval")
		}
		if _, err = s.Approve("tenant", id, "reviewer"); err != nil {
			t.Fatal(err)
		}
		if _, err = s.Approve("tenant", id, "reviewer"); err == nil {
			t.Fatal("duplicate")
		}
	}
	if _, err := s.Suggest(t.Context(), "writer", "tenant", "issueLicence", "v1", []float64{1, 0}); err == nil {
		t.Error("autonomous decision")
	}
	if m.calls != 6 || s.Usage() != 24 || len(s.Audit()) != 12 {
		t.Fatal("audit")
	}
}

func TestLocalInference(t *testing.T) {
	local := Local(func(ctx context.Context, p Prompt) (Result, error) {
		return Result{Text: "draft", Citations: []string{"foreign"}}, nil
	})
	var index Memory
	index.Put(Document{"a", "org", "public", false, []float64{1}})
	s := Service{Model: local, Index: &index, Allowed: func(user, id string) bool { return true }}
	if _, err := s.Suggest(t.Context(), "person", "org", "answer", "v1", []float64{1}); err == nil {
		t.Fatal("unknown citation")
	}
}

func TestGuardedQuestion(t *testing.T) {
	var index Memory
	index.Put(Document{"x", "west", "record", false, []float64{1}})
	model := Local(func(_ context.Context, p Prompt) (Result, error) {
		if p.Question != "find record" {
			t.Fatal("query was lost")
		}
		return Result{Text: "record", Citations: []string{"x"}}, nil
	})
	s := Service{Model: model, Index: &index, Allowed: func(user, id string) bool { return true }}
	embed := func(ctx context.Context, q string) ([]float64, error) { return []float64{1}, nil }
	if _, err := s.Ask(t.Context(), "writer", "west", "v1", "private", true, embed); err == nil {
		t.Fatal("sensitive question")
	}
	id, err := s.Ask(t.Context(), "writer", "west", "v1", "find record", false, embed)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.ReviewFor("east", id, "reviewer"); err == nil {
		t.Error("cross-tenant review")
	}
	if _, err = s.ReviewFor("west", id, "reviewer"); err != nil {
		t.Fatal(err)
	}
}
