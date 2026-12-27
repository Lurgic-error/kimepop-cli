package migration

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
)

// The local GUI checks the proposed revision before publication and again
// before applying it. Check the exact bytes, not just the displayed filename.
var errReviewedSchema = errors.New("reviewed migration changed before writing")

func reviewedRevision(actual string) error {
	if expected := os.Getenv("KIMEPOP_REVIEWED_REVISION"); expected != "" && expected != actual {
		return errReviewedSchema
	}
	return nil
}

// This digest travels only between the local host and the CLI. Include the
// applied history (never a proposed file), followed by records in key order.
// A normal standalone migration does not request or reveal this digest.
type schemaReview struct {
	digest   hash.Hash
	expected string
}

func newSchemaReview(history any) (*schemaReview, error) {
	expected := os.Getenv("KIMEPOP_REVIEWED_DATA")
	if expected == "" {
		return nil, nil
	}
	r := &schemaReview{sha256.New(), expected}
	return r, r.observe("history", history)
}

func (r *schemaReview) observe(module string, row any) error {
	if r == nil {
		return nil
	}
	if json.NewEncoder(r.digest).Encode([]any{module, row}) != nil {
		return errors.New("cannot verify reviewed records")
	}
	return nil
}

func (r *schemaReview) finish(out io.Writer, preview bool) error {
	if r == nil {
		return nil
	}
	actual := fmt.Sprintf("%x", r.digest.Sum(nil))
	if r.expected == "preview" && preview {
		_, err := fmt.Fprintln(out, "review", actual)
		return err
	}
	if r.expected != actual {
		return errReviewedSchema
	}
	return nil
}
