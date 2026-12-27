package schema

import (
	"errors"
	"fmt"
	"slices"
)

// Validate the executable graph, not just the drawn edges. A command can
// reserve a destination even when the generic status endpoint is enabled.
func (m Module) validateCompletion(final []string) error {
	if len(final) == 0 || len(final) > len(m.Statuses) {
		return errors.New("choose final statuses")
	}
	states := map[string]bool{}
	for _, s := range m.Statuses {
		if s != "archived" {
			states[s] = true
		}
	}
	terminal := map[string]bool{}
	for _, s := range final {
		if !states[s] || terminal[s] {
			return errors.New("choose distinct final statuses")
		}
		terminal[s] = true
	}
	initial := m.InitialStatus
	if initial == "" {
		initial = m.Statuses[0]
	}
	generic := m.Actions == nil || slices.Contains(m.Actions, "changeStatus")
	owners := map[string][]Action{}
	for _, a := range m.CustomActions {
		for _, to := range a.To {
			owners[to] = append(owners[to], a)
		}
	}
	out, in := map[string][]string{}, map[string][]string{}
	for _, from := range m.Statuses {
		if !states[from] {
			continue
		}
		next := m.Statuses
		if m.Transitions != nil {
			next = m.Transitions[from]
		}
		for _, to := range next {
			if to == from || !states[to] {
				continue
			}
			if terminal[from] {
				return fmt.Errorf("final status %s has an outgoing transition", from)
			}
			if len(owners[to]) == 0 && !generic || len(owners[to]) > 0 && !slices.ContainsFunc(owners[to], func(a Action) bool { return len(a.From) == 0 || slices.Contains(a.From, from) }) {
				continue
			}
			out[from] = append(out[from], to)
			in[to] = append(in[to], from)
		}
	}
	walk := func(edges map[string][]string, start []string) map[string]bool {
		seen := map[string]bool{}
		queue := slices.Clone(start)
		for len(queue) > 0 {
			step := queue[0]
			queue = queue[1:]
			if seen[step] {
				continue
			}
			seen[step] = true
			queue = append(queue, edges[step]...)
		}
		return seen
	}
	reachable, completes := walk(out, []string{initial}), walk(in, final)
	for _, s := range m.Statuses {
		if states[s] && !reachable[s] {
			return fmt.Errorf("unreachable status %s from %s", s, initial)
		}
	}
	for _, s := range m.Statuses {
		if states[s] && !completes[s] {
			return fmt.Errorf("%s has no path to a final status", s)
		}
	}
	return nil
}
