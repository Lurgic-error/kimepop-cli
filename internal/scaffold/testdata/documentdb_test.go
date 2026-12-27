package main

import (
	"crypto/rand"
	"os"
	"testing"

	adapters "kimepop.local/inventory/internal/documentdb"
	"kimepop.local/inventory/internal/modules"
)

func TestDocumentHTTP(t *testing.T) {
	engine := modules.DefaultDriver
	db, err := adapters.OpenDocument(t.Context(), engine, os.Getenv("DATABASE_URL"), rand.Text(), modules.All)
	if err != nil {
		t.Fatalf("open document repository (%T)", err)
	}
	defer db.DB.Close()
	exerciseHTTP(t, engine, db)
}
