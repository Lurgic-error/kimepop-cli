package adapters

import (
	"context"
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestMongoTransactions(t *testing.T) {
	bin := os.Getenv("KIMEPOP_TEST_MONGOD")
	if bin == "" {
		bin = "mongod"
	}
	dir := t.TempDir()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	cmd := exec.Command(bin, "--bind_ip", "127.0.0.1", "--port", fmt.Sprint(port), "--replSet", "rs0", "--dbpath", dir, "--logpath", filepath.Join(dir, "server.log"), "--wiredTigerCacheSizeGB", "0.25", "--oplogSize", "50")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cmd.Process.Signal(os.Interrupt); cmd.Wait() }()
	client, err := mongo.Connect(options.Client().ApplyURI(fmt.Sprintf("mongodb://127.0.0.1:%d/?directConnection=true", port)).SetServerSelectionTimeout(15 * time.Second))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Disconnect(context.Background())
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	if err = client.Database("admin").RunCommand(ctx, bson.D{{Key: "replSetInitiate", Value: bson.M{"_id": "rs0", "members": bson.A{bson.M{"_id": 0, "host": fmt.Sprintf("localhost:%d", port)}}}}}).Err(); err != nil {
		t.Fatal(err)
	}
	db := client.Database("synthetic")
	for db.CreateCollection(ctx, "records") != nil {
		if ctx.Err() != nil {
			t.Fatal("replica unavailable")
		}
		time.Sleep(time.Second)
	}
	Contract(t, func(scope string) app.Repository {
		return Mongo{Collection: db.Collection("records"), Scope: scope, Unique: map[string][]string{"item": {"name"}}}
	})
	t.Run("numbering and read-only snapshot", func(t *testing.T) {
		repo := Mongo{Collection: db.Collection("records"), Scope: "numbers"}
		seriesContract(t, repo)
		revision := func() int64 {
			var fence struct{ Revision int64 }
			if err := repo.Collection.FindOne(ctx, bson.M{"_id": key("fence", repo.Scope)}).Decode(&fence); err != nil {
				t.Fatal(err)
			}
			return fence.Revision
		}
		before := revision()
		err := repo.Preview(ctx, func(r app.Reader) error {
			if _, ok := r.(app.Tx); ok {
				t.Fatal("preview exposes write methods")
			}
			prior, _, err := ReadNumberSeries(r, "invoice", "ref")
			if err != nil {
				return err
			}
			if err = repo.Transaction(ctx, func(tx app.Tx) error {
				return RegisterNumber(tx, "invoice", "ref", "late", "manual", "now")
			}); err != nil {
				return err
			}
			after, _, err := ReadNumberSeries(r, "invoice", "ref")
			if err != nil {
				return err
			}
			if len(after) != len(prior) || after["late"] != "" {
				t.Fatal("preview saw a concurrent commit")
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if revision() != before+1 {
			t.Fatal("preview advanced the write fence")
		}
	})

}
