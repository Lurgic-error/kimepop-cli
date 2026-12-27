package migration

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// RestoreSQLite publishes a verified managed snapshot under a new name.
// Require a trusted digest before SQLite opens any restored content.
func (p Project) RestoreSQLite(ctx context.Context, dest, expected string, dry bool, out io.Writer) error {
	started := time.Now()
	source := os.Getenv("KIMEPOP_BACKUP_PATH")
	digest, err := hex.DecodeString(expected)
	if p.Driver != "sqlite" || err != nil || len(digest) != sha256.Size || source == "" || dest == "" || strings.ContainsAny(dest, "?#") || strings.HasPrefix(dest, "file:") || dest == ":memory:" {
		return errors.New("expected SQLite project, backup path, fresh destination and SHA-256")
	}
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		if _, err := os.Lstat(dest + suffix); !os.IsNotExist(err) {
			return errors.New("restore destination unavailable")
		}
	}
	info, err := os.Lstat(source)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("invalid backup file")
	}
	if dry {
		fmt.Fprintln(out, "would check snapshot digest and migration history before restoring")
		return nil
	}
	src, err := os.Open(source)
	if err != nil {
		return err
	}
	defer src.Close()
	temp, err := os.MkdirTemp(filepath.Dir(dest), ".restore-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(temp)
	stage := filepath.Join(temp, "snapshot.db")
	f, err := os.OpenFile(stage, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	err = p.copySnapshot(ctx, f, src, expected)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return errors.New("snapshot verification failed")
	}
	p.restorePath = stage
	if err = p.Run(ctx, []string{"verify"}, false, io.Discard); err != nil {
		return errors.New("restored database failed migration verification")
	}
	if err = os.Link(stage, dest); err != nil {
		return errors.New("cannot publish restored database")
	}
	reportRecovery(out, started)
	fmt.Fprintln(out, "restored verified SQLite snapshot")
	return nil
}
