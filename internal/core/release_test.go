package core

import (
	"bytes"
	"testing"
)

func TestInterruptAfterFirstChunk(t *testing.T) {
	var out bytes.Buffer
	count, ok := writeChunks(&out, make([]byte, 1<<20), func() bool { return out.Len() == 0 })
	if count != 65536 || ok || out.Len() != count {
		t.Fatalf("sent %d, complete %t", count, ok)
	}
}
