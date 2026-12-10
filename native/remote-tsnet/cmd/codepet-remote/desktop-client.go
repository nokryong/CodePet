package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"codepet.dev/remote/internal/tailnode"
)

// CodePet hosts use the first eight characters of the bridge's ID. Tailscale
// may append a numeric suffix when another device has the same hostname.
var desktopPeerHost = regexp.MustCompile(`^codepet-[a-f0-9]{8}(-[0-9]+)?\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$`)

func desktopClientHandler(address, secret string, readPeers func(context.Context) (tailnode.MobileStatus, error), transport http.RoundTripper) http.Handler {
	proxy := &httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(p *httputil.ProxyRequest) {
			host, _, _ := strings.Cut(strings.TrimPrefix(p.In.URL.Path, "/pc/"), "/")
			p.SetURL(&url.URL{Scheme: "http", Host: net.JoinHostPort(host, "7420")})
			p.Out.URL.Path = strings.TrimPrefix(p.In.URL.Path, "/pc/"+host)
			p.Out.URL.RawPath = strings.TrimPrefix(p.In.URL.RawPath, "/pc/"+host)
			headers := make(http.Header)
			for _, name := range []string{"Authorization", "Content-Type", "Accept", "Last-Event-Id"} {
				if value := p.In.Header.Get(name); value != "" {
					headers.Set(name, value)
				}
			}
			p.Out.Header = headers
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != address || r.Header.Get("Origin") != "" ||
			subtle.ConstantTimeCompare([]byte(r.Header.Get(sidecarHeader)), []byte(secret)) != 1 {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}

		listing := r.Method == http.MethodGet && r.URL.Path == "/peers"
		host, endpoint, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/pc/"), "/")
		desktopChat := (r.Method == http.MethodPost && endpoint == "v4/invoke") ||
			(r.Method == http.MethodGet && endpoint == "v4/events")
		if !listing && (!strings.HasPrefix(r.URL.Path, "/pc/") || !desktopPeerHost.MatchString(host) ||
			(!strings.HasPrefix(endpoint, "v1/") && !desktopChat) || strings.Contains(endpoint, "\\") ||
			slices.ContainsFunc(strings.Split(endpoint, "/"), func(part string) bool { return part == "." || part == ".." })) {
			http.NotFound(w, r)
			return
		}
		status, err := readPeers(r.Context())
		if err != nil || status.State != "Running" {
			http.Error(w, "CodePet connection is not ready.", http.StatusServiceUnavailable)
			return
		}
		peers := slices.DeleteFunc(slices.Clone(status.Peers), func(peer tailnode.PeerStatus) bool {
			return !desktopPeerHost.MatchString(peer.Host) || peer.Host == status.Host
		})
		if listing {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				Peers []tailnode.PeerStatus `json:"peers"`
			}{Peers: peers})
			return
		}
		if !slices.ContainsFunc(peers, func(peer tailnode.PeerStatus) bool { return peer.Host == host }) {
			http.NotFound(w, r)
			return
		}
		proxy.ServeHTTP(w, r)
	})
}
