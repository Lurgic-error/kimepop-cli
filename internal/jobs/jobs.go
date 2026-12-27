// Package jobs coordinates bounded queues. Work handlers receive identifiers,
// never arbitrary executable instructions or provider credentials.
package jobs

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/telemetry"
	"regexp"
	"slices"
	"time"

	"github.com/robfig/cron/v3"
)

type Spec struct {
	ID, Kind, Cron  string
	Priority, Tries int
	At              time.Time
	Timeout         time.Duration
	Depends         []string
	Zone            string   `json:",omitempty"`
	Weekdays        []int    `json:",omitempty"`
	Holidays        []string `json:",omitempty"`
	Backoff         int      `json:",omitempty"`
	SkipAfter       int      `json:",omitempty"`
	Notification    string   `json:",omitempty"`
	Expiry          string   `json:",omitempty"`
}
type Step struct {
	At      time.Time
	Action  string
	Attempt int
}
type State struct {
	Spec
	Status, Token     string
	Next, Until       time.Time
	Attempt, Progress int
	History           []Step
}
type Lease struct {
	ID, Kind, Tenant, Token string
	Attempt                 int
	Until                   time.Time
}
type Snapshot map[string]State
type Repository interface {
	Load(context.Context, string) (Snapshot, int64, error)
	Commit(context.Context, string, int64, Snapshot) (bool, error)
}
type Service struct {
	Repo   Repository
	Tenant string
	Limit  int
	Clock  func() time.Time
}

var (
	errJob   = errors.New("invalid job or expired worker lease")
	ErrEmpty = errors.New("no work available")
	validID  = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)
)

func (q Service) now() time.Time {
	if q.Clock != nil {
		return q.Clock().UTC()
	}
	return time.Now().UTC()
}
func (q Service) valid() bool {
	return q.Repo != nil && q.Limit > 0 && q.Limit <= 1024 && validID.MatchString(q.Tenant)
}
func (q Service) update(ctx context.Context, change func(Snapshot, time.Time) (bool, error)) error {
	if !q.valid() {
		return errJob
	}
	for range 32 {
		if err := ctx.Err(); err != nil {
			return err
		}
		state, revision, err := q.Repo.Load(ctx, q.Tenant)
		if err != nil {
			return err
		}
		dirty, err := change(state, q.now())
		if err != nil || !dirty {
			return err
		}
		ok, err := q.Repo.Commit(ctx, q.Tenant, revision, state)
		if err != nil || ok {
			return err
		}
	}
	return errors.New("job queue contention")
}
func (s *State) record(now time.Time, action string) {
	s.History = append(s.History, Step{now, action, s.Attempt})
	if len(s.History) > 128 {
		s.History = slices.Clone(s.History[len(s.History)-128:])
	}
}
func (q Service) Get(ctx context.Context, id string) (State, error) {
	if !q.valid() {
		return State{}, errJob
	}
	state, _, err := q.Repo.Load(ctx, q.Tenant)
	if err != nil {
		return State{}, err
	}
	s, ok := state[id]
	if !ok {
		return State{}, errJob
	}
	return s, nil
}
func next(expr string, now time.Time) (time.Time, error) {
	schedule, err := cron.ParseStandard(expr)
	if err != nil {
		return time.Time{}, errJob
	}
	t := schedule.Next(now.UTC())
	if !t.After(now) {
		return time.Time{}, errJob
	}
	return t, nil
}
func (q Service) Schedule(ctx context.Context, s Spec) error {
	if !validID.MatchString(s.ID) || !validID.MatchString(s.Kind) || s.At.IsZero() || s.Tries < 1 || s.Tries > 16 || s.Timeout <= 0 || s.Timeout > 24*time.Hour || len(s.Depends) > 64 || len(s.Cron) > 128 {
		return errJob
	}
	if !s.validTiming() {
		return errJob
	}
	if s.Cron != "" {
		if _, err := next(s.Cron, s.At); err != nil {
			return err
		}
	}
	return q.update(ctx, func(all Snapshot, now time.Time) (bool, error) {
		if old, ok := all[s.ID]; ok {
			a, _ := json.Marshal(old.Spec)
			b, _ := json.Marshal(s)
			if string(a) != string(b) {
				return false, errJob
			}
			return false, nil
		}
		if len(all) >= 4096 {
			return false, errJob
		}
		for _, id := range s.Depends {
			dep, ok := all[id]
			if !ok || dep.Cron != "" || dep.Zone != "" {
				return false, errJob
			}
		}
		j := State{Spec: s, Status: "waiting", Next: s.At}
		j.record(now, "scheduled")
		all[s.ID] = j
		return true, nil
	})
}
func (j *State) failed(now time.Time, reason string) {
	j.Token = ""
	j.Until = time.Time{}
	j.record(now, reason)
	if j.Attempt >= j.Tries {
		j.Status = "failed"
		return
	}
	j.Next = now.Add(min(24*time.Hour, (time.Second*time.Duration(max(j.Backoff, 1)))<<(j.Attempt-1)))
	j.Status = "waiting"
}
func (q Service) Claim(ctx context.Context) (Lease, bool, error) {
	var lease Lease
	err := q.update(ctx, func(all Snapshot, now time.Time) (bool, error) {
		lease = Lease{}
		active := 0
		changed := false
		var pick State
		for id, j := range all {
			if j.Status == "running" {
				if j.Until.After(now) {
					active++
					continue
				}
				j.failed(now, "timeout")
				all[id] = j
				changed = true
			}
			if j.Status != "waiting" || j.Next.After(now) || slices.ContainsFunc(j.Depends, func(dep string) bool { return all[dep].Status != "done" }) {
				continue
			}
			if j.Attempt == 0 && j.SkipAfter > 0 && now.After(j.Next.Add(time.Duration(j.SkipAfter)*time.Minute)) {
				due, err := j.following(now)
				if err != nil {
					return false, err
				}
				j.Next = due
				j.record(now, "missed")
				all[id] = j
				changed = true
				continue
			}
			if pick.ID == "" || j.Priority > pick.Priority || j.Priority == pick.Priority && (j.Next.Before(pick.Next) || j.Next.Equal(pick.Next) && j.ID < pick.ID) {
				pick = j
			}
		}
		if pick.ID == "" || active >= q.Limit {
			return changed, nil
		}
		pick.Attempt++
		pick.Progress = 0
		pick.Status = "running"
		pick.Token = rand.Text()
		pick.Until = now.Add(pick.Timeout)
		pick.record(now, "leased")
		all[pick.ID] = pick
		lease = Lease{pick.ID, pick.Kind, q.Tenant, pick.Token, pick.Attempt, pick.Until}
		return true, nil
	})
	if err != nil {
		return Lease{}, false, err
	}
	return lease, lease.ID != "", nil
}
func (q Service) mutate(ctx context.Context, id, token, op string, value int) error {
	return q.update(ctx, func(all Snapshot, now time.Time) (bool, error) {
		j, ok := all[id]
		if !ok {
			return false, errJob
		}
		switch op {
		case "cancel":
			if j.Status != "waiting" && j.Status != "running" {
				return false, errJob
			}
			j.Status = "cancelled"
			j.Token = ""
			j.Until = time.Time{}
		case "retry":
			if j.Status != "failed" {
				return false, errJob
			}
			j.Status = "waiting"
			j.Attempt = 0
			j.Next = now
		default:
			if j.Status != "running" || j.Token != token || token == "" || !j.Until.After(now) {
				return false, errJob
			}
			switch op {
			case "progress":
				if value <= j.Progress || value >= 100 {
					return false, errJob
				}
				j.Progress = value
			case "fail":
				j.failed(now, "failure")
				all[id] = j
				return true, nil
			case "complete":
				j.Progress = 100
				j.Status = "done"
				j.Token = ""
				j.Until = time.Time{}
				if j.Cron != "" || j.Zone != "" {
					due, err := j.following(now)
					if err != nil {
						return false, err
					}
					j.Next = due
					j.Status = "waiting"
					j.Attempt = 0
				}
			default:
				return false, errJob
			}
		}
		j.record(now, op)
		all[id] = j
		return true, nil
	})
}
func (q Service) Cancel(ctx context.Context, id string) error {
	return q.mutate(ctx, id, "", "cancel", 0)
}
func (q Service) Retry(ctx context.Context, id string) error {
	return q.mutate(ctx, id, "", "retry", 0)
}
func (q Service) Progress(ctx context.Context, id, token string, n int) error {
	return q.mutate(ctx, id, token, "progress", n)
}
func (q Service) Complete(ctx context.Context, id, token string, success bool) error {
	op := "complete"
	if !success {
		op = "fail"
	}
	return q.mutate(ctx, id, token, op, 0)
}
func (q Service) Run(ctx context.Context, work func(context.Context, Lease) error) error {
	if work == nil {
		return errJob
	}
	lease, ok, err := q.Claim(ctx)
	if err != nil {
		return err
	}
	if !ok {
		return ErrEmpty
	}
	worker, cancel := context.WithTimeout(ctx, lease.Until.Sub(q.now()))
	defer cancel()
	worker, finish := telemetry.Begin(worker, "worker", lease.Kind)
	err = work(worker, lease)
	finish(err)
	if err == nil {
		err = worker.Err()
	}
	return errors.Join(err, q.Complete(ctx, lease.ID, lease.Token, err == nil))
}

// Compact removes completed or cancelled entries only after the operator's
// deduplication window. Archive evidence before calling it.
func (q Service) Compact(ctx context.Context, before time.Time) (int, error) {
	var removed int
	err := q.update(ctx, func(all Snapshot, now time.Time) (bool, error) {
		if before.IsZero() || before.After(now) {
			return false, errJob
		}
		removed = 0
		used := map[string]bool{}
		for _, j := range all {
			for _, id := range j.Depends {
				used[id] = true
			}
		}
		for id, j := range all {
			if !used[id] && (j.Status == "done" || j.Status == "cancelled") && len(j.History) > 0 && j.History[len(j.History)-1].At.Before(before) {
				delete(all, id)
				removed++
			}
		}
		return removed > 0, nil
	})
	if err != nil {
		return 0, err
	}
	return removed, nil
}
