package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAccountConfig(t *testing.T) {
	t.Setenv("FIREBASE_API_KEY", " client-key ")
	t.Setenv("FIREBASE_AUTH_DOMAIN", "headroom-test.firebaseapp.com")
	t.Setenv("FIREBASE_PROJECT_ID", "headroom-test")
	t.Setenv("FIREBASE_APP_ID", "")

	fetch := func() *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		(&server{accounts: readAccountConfig()}).routes(".").
			ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/account-config", nil))
		return rec
	}

	if rec := fetch(); rec.Code != http.StatusNoContent || rec.Body.Len() != 0 {
		t.Fatalf("incomplete configuration: got %d %s", rec.Code, rec.Body.String())
	}

	t.Setenv("FIREBASE_APP_ID", "app-id")
	rec := fetch()
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("configuration: got %d, cache policy %q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	var got map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 4 || got["apiKey"] != "client-key" || got["authDomain"] != "headroom-test.firebaseapp.com" ||
		got["projectId"] != "headroom-test" || got["appId"] != "app-id" {
		t.Fatalf("unexpected client configuration: %v", got)
	}
}
