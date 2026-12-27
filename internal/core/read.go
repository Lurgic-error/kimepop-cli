package core

import (
	"net/http"
	"net/url"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func queryInput(r *http.Request, custom schema.Action) (Record, error) {
	input := Record{}

	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return nil, bad("Malformed query")
	}
	for name, values := range params {
		f, ok := custom.Input[name]
		if !ok {
			return nil, bad("Unknown parameter " + name)
		}
		// Preserve each parameter occurrence exactly, including embedded
		// commas. The application normalizes and validates every element
		// using the same rules as JSON bodies and nested action calls.
		if f.Array {
			items := make([]any, len(values))
			for i, value := range values {
				items[i] = value
			}
			input[name] = items
		} else {
			if len(values) != 1 {
				return nil, bad(name + " must be a single value.")
			}
			input[name] = values[0]
		}
	}
	return input, nil
}
