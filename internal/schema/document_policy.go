package schema

import (
	"bytes"
	"encoding/json"
	"errors"
)

// An absent policy retains the original attachment rules. An explicit
// policy must specify both decisions so a typo cannot switch a check off.
type DocumentPolicy struct {
	Classification string   `json:"classification,omitempty"`
	Formats        []string `json:"formats"`
	MaxKiB         int      `json:"maxKiB"`
	Scan           bool     `json:"scan"`
	Signature      bool     `json:"signature"`
}

func (p *DocumentPolicy) UnmarshalJSON(b []byte) error {
	var in struct {
		Classification json.RawMessage `json:"classification"`
		Formats        []string        `json:"formats"`
		MaxKiB         int             `json:"maxKiB"`
		Scan           *bool           `json:"scan"`
		Signature      *bool           `json:"signature"`
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(&in); err != nil || in.Scan == nil || in.Signature == nil {
		return errors.New("explicit document verification requirements are required")
	}
	*p = DocumentPolicy{Formats: in.Formats, MaxKiB: in.MaxKiB, Scan: *in.Scan, Signature: *in.Signature}
	if in.Classification != nil && (json.Unmarshal(in.Classification, &p.Classification) != nil || p.Classification == "") {
		return errors.New("invalid document classification")
	}
	if !p.Valid() {
		return errors.New("invalid document policy")
	}
	return nil
}
func (p DocumentPolicy) Valid() bool {
	switch p.Classification {
	case "":
	case "confidential":
		if !p.Scan {
			return false
		}
	case "restricted":
		if !p.Scan || !p.Signature {
			return false
		}
	default:
		return false
	}
	if p.MaxKiB < 1 || p.MaxKiB > 8192 || len(p.Formats) == 0 {
		return false
	}
	supported := map[string]bool{"txt": true, "csv": true, "png": true, "pdf": true, "jpeg": true}
	for _, format := range p.Formats {
		if !supported[format] {
			return false
		}
		delete(supported, format)
	}
	return true
}

func RequireDocumentPolicy(m Module) Module {
	if m.Release == nil || m.Release.Document == nil {
		panic("missing document policy")
	}
	return RequireRelease(m)
}

// RequireClassifiedDocument keeps generated modules from silently running
// against a pre-classification release adapter.
func RequireClassifiedDocument(m Module) Module {
	if m.Release == nil || m.Release.Document == nil || m.Release.Document.Classification == "" {
		panic("missing document classification")
	}
	return RequireDocumentPolicy(m)
}
