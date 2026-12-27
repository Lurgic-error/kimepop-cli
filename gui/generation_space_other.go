//go:build !linux && !darwin

package gui

// On systems without statfs stay within a conservative memory window.
// Only a bounded number of owners are materialized on disk at any time.
func temporaryBudget(string) int64 { return 512 << 20 }
