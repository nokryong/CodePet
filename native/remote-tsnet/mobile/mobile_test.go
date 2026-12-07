package mobile

import (
	"net/http"
	"net/http/httptest"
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
