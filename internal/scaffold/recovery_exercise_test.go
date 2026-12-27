package scaffold

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestServiceRecoveryExercise(t *testing.T) {
	t.Chdir(t.TempDir())
	secret := make([]byte, 32)
	rand.Read(secret)
	key := base64.StdEncoding.EncodeToString(secret)
	t.Setenv("KIMEPOP_BACKUP_KEY", key)
	for _, svc := range []string{"warehouse", "orders"} {
		run(t, true, "new", svc, "--db", "sqlite")
		t.Chdir(svc)
		run(t, true, "m", "product")
		t.Setenv("DATABASE_URL", "source.db")
		t.Setenv("KIMEPOP_BACKUP_PATH", "snapshot")
		run(t, true, "migrate", "create", "initial")
		run(t, true, "migrate", "apply")
		out := run(t, true, "backup")
		data := read(t, "snapshot")
		if strings.Contains(data, "SQLite format") || strings.Contains(data, "kp_records") {
			t.Fatal("unencrypted backup")
		}
		hash := fmt.Sprintf("%x", sha256.Sum256([]byte(data)))
		mustContain(t, out, "recoveryPoint", svc, hash)
		t.Setenv("KIMEPOP_BACKUP_KEY", base64.StdEncoding.EncodeToString(make([]byte, 32)))
		run(t, false, "restore", "copy.db", hash)
		t.Setenv("KIMEPOP_BACKUP_KEY", key)
		truncated := data[:len(data)-1]
		write(t, "snapshot", truncated)
		run(t, false, "restore", "copy.db", fmt.Sprintf("%x", sha256.Sum256([]byte(truncated))))
		if _, err := os.Stat("copy.db"); !os.IsNotExist(err) {
			t.Fatal("published invalid copy")
		}
		write(t, "snapshot", data)
		mustContain(t, run(t, true, "restore", "copy.db", hash), "recoveryMillis")
		t.Setenv("DATABASE_URL", "copy.db")
		run(t, true, "migrate", "verify")
		mustContain(t, read(t, "deploy/backup.timer"), "OnCalendar=")
		if err := exec.Command("sh", "-n", "deploy/backup.sh").Run(); err != nil {
			t.Fatal(err)
		}
		target := time.Now().UTC().Format(time.RFC3339)
		b, err := exec.Command("sh", "deploy/pitr.sh", target).CombinedOutput()
		if err != nil {
			t.Fatal(err, string(b))
		}
		mustContain(t, string(b), "recovery_target_time", target, "restore_command", "recovery_target_action")
		if exec.Command("sh", "deploy/pitr.sh", "bad'").Run() == nil {
			t.Error("unsafe time")
		}
		t.Chdir("..")
	}
}
