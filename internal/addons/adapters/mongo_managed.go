package adapters

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

func (m Mongo) Close() error {
	return m.Collection.Database().Client().Disconnect(context.Background())
}

func (m Mongo) PingContext(ctx context.Context) error {
	return m.Collection.Database().Client().Ping(ctx, nil)
}

// OpenMongo requires a dedicated database and a transaction-capable deployment.
// Only the migration principal installs the bucket index.
func OpenMongo(ctx context.Context, dsn, scope string, modules []app.Module, apply bool) (Mongo, error) {
	var repo Mongo
	u, err := url.Parse(dsn)
	if err != nil || (u.Scheme != "mongodb" && u.Scheme != "mongodb+srv") || scope == "" {
		return repo, errUnsupported
	}
	name := strings.TrimPrefix(u.Path, "/")
	if name == "" || name == "admin" || name == "local" || name == "config" || strings.ContainsAny(name, "/.$ ") {
		return repo, errUnsupported
	}
	repo.Scope = scope
	repo.Unique = map[string][]string{}
	repo.combinations = map[string][][]string{}
	repo.indexed = map[string]map[string]bool{}
	for _, m := range modules {
		if err := ValidateDocument(m.Module, "mongodb"); err != nil {
			return Mongo{}, err
		}
		repo.combinations[m.Key] = uniqueCombinations(m.Module)
		repo.indexed[key("record", scope, m.Key)] = documentIndexFields(m.Module)
		for k, f := range m.Fields {
			if f.Unique || f.OneToOne {
				repo.Unique[m.Key] = append(repo.Unique[m.Key], k)
			}
		}
	}
	repo.protection, err = store.ProtectDocuments(ctx, modules)
	if err != nil {
		return Mongo{}, err
	}
	client, err := mongo.Connect(options.Client().ApplyURI(dsn))
	if err != nil {
		return Mongo{}, errors.New("invalid MongoDB configuration")
	}
	repo.Collection = client.Database(name).Collection("kp_documents")
	if err := repo.prepare(ctx, apply); err != nil {
		repo.Close()
		return Mongo{}, errors.New("check MongoDB replica set, database grants and kp_documents index")
	}
	return repo, nil
}

func (m Mongo) prepare(ctx context.Context, apply bool) error {
	var hello struct{ SetName, Msg string }
	if err := m.Collection.Database().RunCommand(ctx, bson.D{{Key: "hello", Value: 1}}).Decode(&hello); err != nil || hello.SetName == "" && hello.Msg != "isdbgrid" {
		return errUnsupported
	}
	indexes := m.Collection.Indexes()
	if apply {
		_, err := indexes.CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{Key: "bucket", Value: 1}}, Options: options.Index().SetName("kp_documents_bucket")})
		if err != nil {
			return err
		}
	}
	cursor, err := indexes.List(ctx)
	if err != nil {
		return err
	}
	defer cursor.Close(ctx)
	for cursor.Next(ctx) {
		var index struct {
			Name   string
			Key    bson.D
			Unique bool
		}
		if err := cursor.Decode(&index); err != nil {
			return err
		}
		if index.Name == "kp_documents_bucket" && !index.Unique && len(index.Key) == 1 && index.Key[0].Key == "bucket" && index.Key[0].Value == int32(1) {
			return nil
		}
	}
	return errUnsupported
}

func (m Mongo) ReserveLogin(ctx context.Context, network, pair string, now time.Time) (func(), error) {
	return reserveLogin(ctx, m, network, pair, now)
}
func (m Mongo) ReserveRequests(ctx context.Context, limits map[string]int, now time.Time, window time.Duration) (bool, error) {
	return reserveRequests(ctx, m, limits, now, window)
}
