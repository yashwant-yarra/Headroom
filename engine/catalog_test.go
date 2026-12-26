package engine

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
)

// The browser's copy of the defaults must match the engine's.
// After changing Catalog, run: UPDATE_CATALOG=1 go test ./engine -run TestCatalogCopy
func TestCatalogCopy(t *testing.T) {
	const file = "../web/src/catalog.json"
	want, err := json.MarshalIndent(Catalog, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if os.Getenv("UPDATE_CATALOG") != "" {
		if err := os.WriteFile(file, want, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s is out of date. Run: UPDATE_CATALOG=1 go test ./engine -run TestCatalogCopy", file)
	}
}
