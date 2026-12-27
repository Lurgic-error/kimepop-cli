package scaffold

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"go/format"
	"io"
	"os"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	"github.com/Lurgic-error/kimepop-cli/internal/migration"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	_ "github.com/go-sql-driver/mysql"
	_ "github.com/microsoft/go-mssqldb"
	_ "github.com/sijms/go-ora/v2"
)

func documentDriver(engine string) string {
	switch engine {
	case "mongodb":
		return "go.mongodb.org/mongo-driver/v2/mongo"
	case "mysql":
		return "github.com/go-sql-driver/mysql"
	case "oracle":
		return "github.com/sijms/go-ora/v2"
	case "sqlserver":
		return "github.com/microsoft/go-mssqldb"
	}
	return ""
}

func validDatabase(engine string, enterprise bool) bool {
	return engine == "postgres" || engine == "sqlite" || !enterprise && documentDriver(engine) != ""
}

// Ordinary generation only writes modules. Verify the installed managed
// path before depending on field protection or durable replay.
// A version string or a function name in a comment cannot establish this.
func (p project) checkDocumentProtection(replace func([]byte) []byte) error {
	if p.Database != "mysql" && p.Database != "mongodb" {
		return nil
	}
	var encrypted, replay bool
	for _, m := range p.modules {
		replay = replay || m.IdempotencySeconds > 0 || m.UsesCommandReceipts()
		for _, f := range m.Fields {
			if f.Type == "encrypted" {
				encrypted = true
				break
			}
		}
		if encrypted && replay {
			break
		}
	}
	if !encrypted && !replay {
		return nil
	}
	root, err := os.OpenRoot(p.root)
	if err != nil {
		return err
	}
	defer root.Close()
	opener, unit := "managed.go", "sql.go"
	if p.Database == "mongodb" {
		opener, unit = "mongo_managed.go", "mongo.go"
	}
	required := []string{"internal/documentdb/" + opener, "internal/documentdb/" + unit, "internal/documentdb/adapters.go"}
	purpose := "encrypted fields"
	if encrypted {
		required = append(required, "internal/store/document_protection.go", "internal/store/protection.go", "internal/store/envelope.go")
	}
	if replay {
		purpose = "request replay"
		required = append(required, "internal/documentdb/receipts.go")
		if opener != "managed.go" {
			required = append(required, "internal/documentdb/managed.go")
		}
	}
	for _, name := range required {
		upgrade := fmt.Errorf("cannot verify %s in %s. Review kimepop-go upgrade --dry-run and apply the runtime upgrade before generating", purpose, name)
		info, err := root.Lstat(name)
		if err != nil || !info.Mode().IsRegular() {
			return upgrade
		}
		current, err := root.ReadFile(name)
		if err != nil {
			return upgrade
		}
		src := strings.Replace(name, "internal/documentdb/", "internal/addons/adapters/", 1)
		trusted, err := format.Source(append([]byte(banner), replace(asset(src))...))
		if err != nil {
			return err
		}
		if !bytes.Equal(current, trusted) {
			formatted, err := format.Source(current)
			if err != nil {
				return upgrade
			}
			// The SQL Server deadlock change did not alter MySQL writes.
			// Accept only the whole prior writer and its own module imports.
			if p.Database == "mysql" && name == "internal/documentdb/sql.go" {
				const previous = "8805a7e8c43dcc921e2593a8e6423867bcec01dcc1a4c220b8c4915ca0d7b4f4"
				// The digest predates the CLI module rename.
				identity := []byte("github.com/Lurgic-error/kimepop")
				module := []byte("kimepop.local/" + p.Name)
				base := bytes.ReplaceAll(formatted, module, identity)
				if contentHash(base) == previous && bytes.Equal(bytes.ReplaceAll(base, identity, module), formatted) {
					continue
				}
			}
			// The prior encrypted MySQL adapter differs only in its capability
			// check. Accept its exact managed source for non-replay projects.
			if !replay && name == "internal/documentdb/managed.go" && !bytes.Equal(formatted, trusted) {
				trusted = bytes.Replace(trusted, []byte("(m.IdempotencySeconds != 0 || m.UsesCommandReceipts()) && (!extended || m.IAM)"), []byte("m.IdempotencySeconds != 0 || m.UsesCommandReceipts()"), 1)
			}
			if !bytes.Equal(formatted, trusted) {
				return upgrade
			}
		}
	}
	return nil
}

func (p project) documentMigration(ctx context.Context, project migration.Project, cmd string, args []string, dry bool, out io.Writer) error {
	if cmd != "migrate" || len(args) == 0 {
		return errors.New("expected a document migration command")
	}
	switch args[0] {
	case "plan":
		if err := p.documentStorage(ctx, args, dry, out); err != nil {
			return err
		}
	case "apply":
		if err := project.Run(ctx, args, true, io.Discard); err != nil {
			return err
		}
		if !dry {
			// Check field keys before even the initial table/index installation.
			if _, err := store.ProtectDocuments(ctx, project.Modules); err != nil {
				return err
			}
		}
		if err := p.documentStorage(ctx, args, dry, out); err != nil {
			return err
		}
	}
	return project.Run(ctx, args, dry, out)
}

func (p project) documentStorage(ctx context.Context, args []string, dry bool, out io.Writer) error {
	switch args[0] {
	case "plan":
		if p.Database == "mongodb" {
			_, err := fmt.Fprintln(out, "Create kp_documents collection with kp_documents_bucket index on bucket (ascending). Requires a replica set or mongos.")
			return err
		}
		stmts, err := adapters.ManagedPlan(p.Database)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(out, strings.Join(stmts, ";\n")+";")
		return err

	}
	if dry {
		fmt.Fprintln(out, "would", args[0], p.Database, "document schema")
		return nil
	}
	if d := os.Getenv("DB_DRIVER"); d != "" && d != p.Database {
		return errors.New("DB_DRIVER differs from project database")
	}
	if p.Database == "mongodb" {
		db, err := adapters.OpenMongo(ctx, os.Getenv("DATABASE_URL"), p.Name, nil, true)
		if err != nil {
			return err
		}
		defer db.Close()
		_, err = fmt.Fprintln(out, "mongodb document schema verified")
		return err
	}
	db, err := adapters.Connect(ctx, p.Database, os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer db.Close()
	if adapters.ApplyDocument(ctx, db, p.Database) != nil {
		return errors.New("document schema check failed. Review the schema, index and database grants")
	}
	fmt.Fprintln(out, p.Database, "document schema verified")
	return nil
}
