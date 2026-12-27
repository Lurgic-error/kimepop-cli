//go:build linux || darwin

package gui

import "golang.org/x/sys/unix"

func temporaryBudget(dir string) int64 {
	var stat unix.Statfs_t
	if unix.Statfs(dir, &stat) != nil {
		return 256 << 20
	}
	return int64(stat.Bavail) * int64(stat.Bsize) / 4
}
