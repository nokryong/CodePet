package mobile

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestProxyEndpointRequiresItsPathAndTrustsOnlyTheBundledOrigin(t *testing.T) {
	const addr = "127.0.0.1:12345"
	const prefix = "/private-prefix"
	for _, tc := range []struct {
		name, method, url, origin string
		status                    int
		forward                   bool
	}{
		{"bundled app", "GET", "http://" + addr + prefix + "/v1/events", appOrigin, 200, true},
		{"preflight", "OPTIONS", "http://" + addr + prefix + "/v1/events", appOrigin, 204, false},
		{"unknown origin", "POST", "http://" + addr + prefix + "/v1/events", "https://example.com", 403, false},
		{"wrong host", "GET", "http://example.com" + prefix + "/v1/events", appOrigin, 404, false},
		{"wrong path", "GET", "http://" + addr + "/v1/events", appOrigin, 404, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			handler := proxyHandler(addr, prefix, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				called = true
				if r.URL.Path != "/v1/events" {
					t.Fatalf("unexpected proxy path: %s", r.URL.Path)
				}
			}))
			r := httptest.NewRequest(tc.method, tc.url, nil)
			r.Header.Set("Origin", tc.origin)
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if called != tc.forward || w.Code != tc.status {
				t.Fatalf("forwarded=%t, status=%d", called, w.Code)
			}
		})
	}
}

func TestProxyAllowsPreflightForRoomUpdatesAndMemoryDeletion(t *testing.T) {
	const addr = "127.0.0.1:12345"
	const prefix = "/private-prefix"
	handler := proxyHandler(addr, prefix, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("preflight must not reach the desktop")
	}))
	for method, route := range map[string]string{
		http.MethodPatch:  "/v1/rooms/example",
		http.MethodDelete: "/v1/memories/example",
	} {
		req := httptest.NewRequest(http.MethodOptions, "http://"+addr+prefix+route, nil)
		req.Header.Set("Origin", appOrigin)
		req.Header.Set("Access-Control-Request-Method", method)
		req.Header.Set("Access-Control-Request-Headers", "authorization,content-type")
		res := httptest.NewRecorder()

		handler.ServeHTTP(res, req)

		methods := strings.Split(res.Header().Get("Access-Control-Allow-Methods"), ", ")
		if res.Code != http.StatusNoContent || res.Header().Get("Access-Control-Allow-Origin") != appOrigin || !slices.Contains(methods, method) {
			t.Errorf("preflight for %s %s: status=%d, headers=%v", method, route, res.Code, res.Header())
		}
	}
}
