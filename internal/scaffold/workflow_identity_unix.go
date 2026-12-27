//go:build unix

package scaffold

import (
	"fmt"
	"os"
	"syscall"
)

// A byte-identical replacement checkout is still a different approval target.
func workflowFileIdentity(_ *os.File, info os.FileInfo) (string, error) {
	id, ok := info.Sys().(*syscall.Stat_t)
	if !ok || (!info.IsDir() && id.Nlink != 1) {
		return "", errWorkflowChanged
	}
	return fmt.Sprintf("%d:%d", id.Dev, id.Ino), nil
}
