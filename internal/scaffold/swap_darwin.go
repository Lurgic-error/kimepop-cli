package scaffold

import "golang.org/x/sys/unix"

func exchangeWorkspace(stage, dest string) error {
	return unix.RenamexNp(stage, dest, unix.RENAME_SWAP)
}
