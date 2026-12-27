package core

import (
	"context"
	"crypto/sha256"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"net/http"
	"slices"
	"strings"
)

type deadlineReader interface {
	DeadlineStatus(context.Context, string) (jobs.State, bool, error)
}

func portalHuman(actor Record) bool {
	id, _ := actor["userId"].(string)
	return id != "" && !strings.HasPrefix(id, "service:") && actor["principalType"] != "service"
}

func deadlinePath(m Module, auth Auth, actor Record, grants []string) string {
	if m.Schedule == nil || m.Portal == nil || !m.Portal.Timeline || auth.Dev || !portalHuman(actor) || !slices.Contains(grants, m.Key+":deadlineHistory") {
		return ""
	}
	for _, action := range []string{"list", "find"} {
		if !slices.ContainsFunc(m.Routes, func(r schema.Route) bool {
			return !r.Bulk && r.Action == action && auth.Allows(actor, grants, r.Permission)
		}) {
			return ""
		}
	}
	return fmt.Sprintf("/portal/deadlines/deadline-%x-v%d", sha256.Sum256([]byte(m.Key)), m.Schedule.Version)
}

// The authorized reader sees a single current schedule. Never export
// lease credentials, queue snapshots, arbitrary handler output or case data.
func mountDeadlineHistory(mux *http.ServeMux, repo Repository, modules []Module, auth Auth) {
	reader, ok := repo.(deadlineReader)
	if !ok {
		return
	}
	mux.HandleFunc("GET /portal/deadlines/{job}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		actor, grants, err := principal(auth, r)
		if err != nil {
			fail(w, err)
			return
		}
		if _, _, err := linkScope(auth, r, access{actor: actor, grants: grants}); err != nil {
			fail(w, err)
			return
		}
		for _, m := range modules {
			if path := deadlinePath(m, auth, actor, grants); path == "" || path != r.URL.Path {
				continue
			}
			id := r.PathValue("job")
			job, active, err := reader.DeadlineStatus(r.Context(), id)
			if err != nil {
				fail(w, err)
				return
			}
			result := Record{"version": m.Schedule.Version, "state": "inactive"}
			if active {
				if job.ID != id || job.Kind != "deadlines" {
					fail(w, forbidden)
					return
				}
				result["state"] = job.Status
				if job.Status == "waiting" {
					result["next"] = job.Next
				}
				if job.Status == "running" {
					result["until"] = job.Until
				}
				steps := []Record{}
				for _, step := range job.History {
					steps = append(steps, Record{"at": step.At, "action": step.Action, "attempt": step.Attempt})
				}
				result["history"] = steps
			}
			send(w, 200, Record{"data": result})
			return
		}
		fail(w, forbidden)
	})
}
