package gui

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/scaffold"
)

type copyReply struct{ data bytes.Buffer }

func (r *copyReply) Write(b []byte) (int, error) {
	if len(b) > 2048-r.data.Len() {
		return 0, io.ErrShortWrite
	}
	return r.data.Write(b)
}

type copyReceipt struct {
	Operation string   `json:"operation"`
	Driver    string   `json:"driver"`
	Revision  int      `json:"revision"`
	SHA256    string   `json:"sha256,omitempty"`
	DryRun    bool     `json:"dryRun,omitempty"`
	Pending   []string `json:"pending,omitempty"`
}

func (r copyReceipt) matches(job scaffold.DocumentCopy) bool {
	if r.Driver != job.Driver || r.Revision < 1 || r.DryRun != job.DryRun {
		return false
	}
	operation := "backup"
	pending := []string{"native-backup", "publish-copy"}
	if job.Target != "" {
		operation = "restore"
		pending = []string{"create-database", "native-restore", "verify-copy"}
		if r.SHA256 != job.Approved {
			return false
		}
	}
	if job.DryRun {
		return r.Operation == operation+"-preview" && slices.Equal(r.Pending, pending) && r.SHA256 == job.Approved
	}
	return r.Operation == operation && len(r.Pending) == 0 && regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(r.SHA256)
}

// RunDocumentCopy uses only the verified operator installation. Credentials
// are passed by a minimal environment, separate from the private request.
func RunDocumentCopy(ctx context.Context, job scaffold.DocumentCopy, out io.Writer) error {
	node, script := installedConsole()
	if node == "" || script == "" || !matchingOperatorCommand(script, "goBackup.js", "data.js") {
		return errors.New("this copy needs the matching Node.js kimepop companion on PATH or an absolute KIMEPOP_NODE_CLI")
	}
	helper := filepath.Join(filepath.Dir(filepath.Dir(script)), "commands", "goBackup.js")
	if real, err := filepath.EvalSymlinks(helper); err != nil || real != helper {
		return errors.New("check the installed database copy companion")
	}
	// Refuse a missing or service-local executable before reserving a new
	// database. A preview can still check the archive without running tools.
	if !job.DryRun {
		tool := "mysqldump"
		switch {
		case job.Driver == "mongodb" && job.Target != "":
			tool = "mongorestore"
		case job.Driver == "mongodb":
			tool = "mongodump"
		case job.Target != "":
			tool = "mysql"
		}
		if installedProgram(tool) == "" {
			return fmt.Errorf("install the %s database tool on a trusted PATH outside the service", tool)
		}
	}
	// A native tool or utility inside the selected service is never trusted,
	// even when its parent directories have been added to PATH.
	root, err := filepath.EvalSymlinks(job.Root)
	if err != nil {
		return errors.New("check the service directory")
	}
	var dirs []string
	for _, folder := range filepath.SplitList(os.Getenv("PATH")) {
		if !filepath.IsAbs(folder) {
			continue
		}
		real, err := filepath.EvalSymlinks(folder)
		if err != nil {
			continue
		}
		if rel, err := filepath.Rel(root, real); err != nil || !filepath.IsLocal(rel) {
			dirs = append(dirs, real)
		}
	}
	data, err := json.Marshal(job)
	if err != nil {
		return errors.New("check the database copy request")
	}
	command := exec.CommandContext(ctx, node, helper)
	command.Dir = root
	command.Env = []string{
		"PATH=" + strings.Join(dirs, string(os.PathListSeparator)),
		"NODE_NO_WARNINGS=1",
		"DATABASE_URL=" + os.Getenv("DATABASE_URL"),
		"KIMEPOP_BACKUP_PATH=" + os.Getenv("KIMEPOP_BACKUP_PATH"),
	}
	for _, name := range []string{"SystemRoot", "MYSQL_SERVER_PUBLIC_KEY_FILE"} {
		if value := os.Getenv(name); value != "" {
			command.Env = append(command.Env, name+"="+value)
		}
	}
	var result copyReply
	command.WaitDelay = 5 * time.Second
	command.Stdin, command.Stdout, command.Stderr = bytes.NewReader(data), &result, io.Discard
	if err := command.Run(); err != nil {
		return errors.New("database copy unconfirmed. Inspect the destination and matching companion before retrying")
	}
	var response struct {
		Message string       `json:"message"`
		Receipt *copyReceipt `json:"receipt"`
	}
	decoder := json.NewDecoder(&result.data)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&response) != nil || decoder.Decode(new(any)) != io.EOF ||
		(response.Message == "") == (response.Receipt == nil) ||
		response.Receipt != nil && !response.Receipt.matches(job) {
		return errors.New("database copy unconfirmed. Inspect the destination before retrying")
	}
	if response.Message != "" {
		return errors.New(response.Message)
	}
	return json.NewEncoder(out).Encode(response.Receipt)
}
