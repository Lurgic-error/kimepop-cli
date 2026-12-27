//go:build !linux && !darwin

package scaffold

import "errors"

func exchangeWorkspace(stage, dest string) error {
	return errors.New("atomic workspace sync requires directory exchange support")
}
