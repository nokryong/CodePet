package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestAuthenticatedProxyUsesOnlyTailnetIdentity(t *testing.T) {
	forwarded := make(chan http.Header, 2)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		forwarded <- r.Header.Clone()
		w.WriteHeader(http.StatusNoContent)
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	req.Header.Set(loginHeader, "spoofed@example.com")
	req.Header.Set(sidecarHeader, "spoofed-secret")
	req.Header.Set("x-CoDePeT-Future", "spoofed-metadata")
	req.Header.Set("X-Test-Hop", "hop-only")
	req.Header.Set("Connection", loginHeader+", X-Test-Hop")
	response := httptest.NewRecorder()
	authenticatedProxy(func(_ context.Context, address string) (string, error) {
		if address != req.RemoteAddr {
			t.Fatalf("expected authentication of the transport peer, got %q", address)
		}
		return "owner@example.com", nil
	}, "bridge-secret", target).ServeHTTP(response, req)
	if response.Code != http.StatusNoContent {
		t.Fatalf("authenticated request was not forwarded: %d", response.Code)
	}
	headers := <-forwarded
	if got := headers.Values(loginHeader); len(got) != 1 || got[0] != "owner@example.com" {
		t.Fatalf("unexpected identity header: %v", got)
	}
	if got := headers.Get(sidecarHeader); got != "bridge-secret" {
		t.Fatal("the bridge received the wrong sidecar credential")
	}
	if headers.Get("X-CodePet-Future") != "" || headers.Get("X-Test-Hop") != "" {
		t.Fatal("client-owned headers crossed the bridge")
	}

	response = httptest.NewRecorder()
	authenticatedProxy(func(context.Context, string) (string, error) {
		return "", errors.New("unknown peer")
	}, "bridge-secret", target).ServeHTTP(response, req)
	if len(forwarded) != 0 || response.Code != http.StatusForbidden {
		t.Fatalf("unknown peer was not refused: %d", response.Code)
	}
}
