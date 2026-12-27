package schema

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"testing"
)

func TestNodeFieldRules(t *testing.T) {
	f, err := os.Open("testdata/node_rules.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	rows := bufio.NewScanner(f)
	n := 0
	for rows.Scan() {
		n++
		var tc struct {
			Field   Field
			Value   any
			Message string
		}
		if err := json.Unmarshal(rows.Bytes(), &tc); err != nil {
			t.Fatal(err)
		}
		t.Run(fmt.Sprintf("%s/%03d", tc.Field.Type, n), func(t *testing.T) {
			got := ""
			if err := tc.Field.Validate(tc.Value); err != nil {
				got = err.Error()
			}
			if got != tc.Message {
				t.Errorf("got %q want %q", got, tc.Message)
			}
		})
	}
	if rows.Err() != nil || n != 224 {
		t.Fatal("invalid rule fixture", rows.Err())
	}
}
