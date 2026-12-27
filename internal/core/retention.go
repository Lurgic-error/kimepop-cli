package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func ArchiveExpired(ctx context.Context, db DirectoryRepository, modules []Module, auth Auth, raw, config string) (int, error) {
	var policy app.ArchivePolicy
	decoder := json.NewDecoder(strings.NewReader(config))
	decoder.DisallowUnknownFields()
	if db == nil || auth.Dev || auth.Authority == nil || !db.EnterpriseScope(auth.Authority.Scope()) || len(config) > 4096 || schema.CheckJSON([]byte(config)) != nil || decoder.Decode(&policy) != nil {
		return 0, errors.New("invalid retention configuration")
	}
	auth.Revocations = db
	r, err := http.NewRequestWithContext(ctx, http.MethodPost, "/retention-archive", nil)
	if err != nil {
		return 0, err
	}
	r.Header.Set("Authorization", "Bearer "+raw)
	actor, grants, err := principal(auth, r)
	if err != nil {
		return 0, err
	}
	return app.New(db, modules, auth).ArchiveExpired(ctx, actor, grants, policy)
}
