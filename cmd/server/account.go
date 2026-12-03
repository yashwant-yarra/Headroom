package main

import (
	"net/http"
	"os"
	"strings"
)

// These values identify the Firebase web app. They are public client config.
type accountConfig struct {
	APIKey     string `json:"apiKey"`
	AuthDomain string `json:"authDomain"`
	ProjectID  string `json:"projectId"`
	AppID      string `json:"appId"`
}

func readAccountConfig() *accountConfig {
	cfg := accountConfig{
		APIKey:     strings.TrimSpace(os.Getenv("FIREBASE_API_KEY")),
		AuthDomain: strings.TrimSpace(os.Getenv("FIREBASE_AUTH_DOMAIN")),
		ProjectID:  strings.TrimSpace(os.Getenv("FIREBASE_PROJECT_ID")),
		AppID:      strings.TrimSpace(os.Getenv("FIREBASE_APP_ID")),
	}
	if cfg.APIKey == "" || cfg.AuthDomain == "" || cfg.ProjectID == "" || cfg.AppID == "" {
		return nil
	}
	return &cfg
}

func (s *server) handleAccountConfig(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.accounts == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, http.StatusOK, s.accounts)
}
