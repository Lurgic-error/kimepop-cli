//go:build !unix && !windows

package scaffold

import (
	"errors"
	"os"
)

func workflowFileIdentity(*os.File, os.FileInfo) (string, error) {
	return "", errors.New("managed workflow edits require stable filesystem identities")
}
