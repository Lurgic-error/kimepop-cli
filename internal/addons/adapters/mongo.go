package adapters

import (
	"context"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/mongo/readconcern"
)

// Mongo requires a transaction-capable replica set. The scope fence prevents
// concurrent snapshots from accepting conflicting uniqueness decisions.
type Mongo struct {
	Collection   *mongo.Collection
	Scope        string
	Unique       map[string][]string
	combinations map[string][][]string
	indexed      map[string]map[string]bool
	protection   store.DocumentProtection
}
type mongoStorage struct {
	ctx        context.Context
	collection *mongo.Collection
	indexed    map[string]map[string]bool
}

func (m Mongo) unit(ctx context.Context) transaction {
	return transaction{
		storage: mongoStorage{ctx, m.Collection, m.indexed}, scope: m.Scope, unique: m.Unique,
		combinations: m.combinations, protection: m.protection,
	}
}

func (m Mongo) Transaction(ctx context.Context, fn func(app.Tx) error) error {
	if m.Collection == nil || m.Scope == "" {
		return errUnsupported
	}
	session, err := m.Collection.Database().Client().StartSession()
	if err != nil {
		return err
	}
	defer session.EndSession(ctx)
	_, err = session.WithTransaction(ctx, func(sc context.Context) (any, error) {
		if _, err := m.Collection.UpdateOne(sc, bson.M{"_id": key("fence", m.Scope)}, bson.M{"$inc": bson.M{"revision": 1}}, options.UpdateOne().SetUpsert(true)); err != nil {
			return nil, err
		}
		return nil, fn(numberTransaction{m.unit(sc), nil})
	})
	return err
}
func (s mongoStorage) scan(bucket, id string) ([]document, error) {
	return s.search(bucket, id, nil)
}
func (s mongoStorage) search(bucket, id string, equal map[string]string) ([]document, error) {
	filter := bson.M{"bucket": bucket}
	// An existing deployment may still contain rows without projections.
	// Include those candidates until an approved migration populates them.
	var matches bson.A
	for name, value := range equal {
		if s.indexed[bucket][name] {
			field := "indexed." + name
			matches = append(matches, bson.M{"$or": bson.A{bson.M{field: value}, bson.M{field: bson.M{"$exists": false}}}})
		}
	}
	if len(matches) > 0 {
		filter["$and"] = matches
	}
	if id != "" {
		filter["_id"] = key(bucket, id)
	}
	rows, err := s.collection.Find(s.ctx, filter)
	if err != nil {
		return nil, err
	}
	defer rows.Close(s.ctx)
	var list []document
	for rows.Next(s.ctx) {
		var entry struct {
			ID   string `bson:"_id"`
			Data document
		}
		if err := rows.Decode(&entry); err != nil {
			return nil, err
		}
		if entry.Data.ID == "" || entry.ID != key(bucket, entry.Data.ID) || entry.Data.Revision < 1 || id != "" && entry.Data.ID != id {
			return nil, errUnsupported
		}
		list = append(list, entry.Data)
	}
	return list, rows.Err()
}
func (s mongoStorage) change(bucket string, d document, expected int, remove bool) error {
	id := key(bucket, d.ID)
	filter := bson.M{"_id": id, "data.revision": expected}
	if remove {
		result, err := s.collection.DeleteOne(s.ctx, filter)
		if err != nil {
			return err
		}
		if result.DeletedCount != 1 {
			return app.ErrConflict
		}
		return nil
	}
	value := bson.M{"_id": id, "bucket": bucket, "data": d}
	if fields := s.indexed[bucket]; len(fields) > 0 {
		row, err := unpack(d)
		if err != nil {
			return err
		}
		projection := bson.M{}
		for name := range fields {
			if v := row[name]; v != nil {
				switch v.(type) {
				case string, bool, float64:
					projection[name] = v
				default:
					return errUnsupported
				}
			}
		}
		value["indexed"] = projection
	}
	if expected == 0 {
		_, err := s.collection.InsertOne(s.ctx, value)
		if mongo.IsDuplicateKeyError(err) {
			return app.ErrConflict
		}
		return err
	}
	result, err := s.collection.ReplaceOne(s.ctx, filter, value)
	if mongo.IsDuplicateKeyError(err) {
		return app.ErrConflict
	}
	if err != nil {
		return err
	}
	if result.MatchedCount != 1 {
		return app.ErrConflict
	}
	return nil
}

// Preview takes a read-only snapshot across all buckets. It performs no fence write.
func (m Mongo) Preview(ctx context.Context, fn func(app.Reader) error) error {
	if m.Collection == nil || m.Scope == "" {
		return errUnsupported
	}
	session, err := m.Collection.Database().Client().StartSession()
	if err != nil {
		return err
	}
	defer session.EndSession(ctx)
	if err = session.StartTransaction(options.Transaction().SetReadConcern(readconcern.Snapshot())); err != nil {
		return err
	}
	defer session.AbortTransaction(ctx)
	sc := mongo.NewSessionContext(ctx, session)
	return fn(m.unit(sc).preview())
}
