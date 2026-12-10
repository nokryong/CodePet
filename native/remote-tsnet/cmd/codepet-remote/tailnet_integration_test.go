//go:build codepet_remote_integration

package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"codepet.dev/remote/internal/tailnode"
	"tailscale.com/ipn/store/mem"
	"tailscale.com/net/netns"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

func TestEmbeddedNodesReachBridge(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	netns.SetEnabled(false)
	t.Cleanup(func() { netns.SetEnabled(true) })
	control := &testcontrol.Server{
		DERPMap:          integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1"),
		DNSConfig:        &tailcfg.DNSConfig{Proxied: true},
		MagicDNSDomain:   "codepet-test.ts.net",
		AllNodesSameUser: true,
		Logf:             logger.Discard,
	}
	control.HTTPTestServer = httptest.NewServer(control)
	t.Cleanup(control.HTTPTestServer.Close)
	newNode := func(host string) *tsnet.Server {
		node := &tsnet.Server{Dir: t.TempDir(), Hostname: host, ControlURL: control.HTTPTestServer.URL,
			Store: new(mem.Store), Ephemeral: true, UserLogf: logger.Discard}
		t.Cleanup(func() { _ = node.Close() })
		return node
	}
	pc := newNode("codepet-1234abcd")
	status, err := pc.Up(ctx)
	if err != nil {
		t.Fatal(err)
	}
	localhostBridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(sidecarHeader) != "test-secret" || r.Header.Get(loginHeader) == "" || r.Header.Get("X-CodePet-Test") != "" ||
			r.Header.Get("Authorization") != "Bearer paired-device" {
			http.Error(w, "invalid transport headers", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "event: ping\ndata: {}\n\n")
	}))
	t.Cleanup(localhostBridge.Close)
	target, err := url.Parse(localhostBridge.URL)
	if err != nil {
		t.Fatal(err)
	}
	local, err := pc.LocalClient()
	if err != nil {
		t.Fatal(err)
	}
	listener, err := pc.Listen("tcp", ":7420")
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: authenticatedProxy(identityFor(local), "test-secret", target)}
	t.Cleanup(func() { _ = server.Close() })
	go func() { _ = server.Serve(listener) }()

	phone := newNode("codepet-phone")
	if _, err := phone.Up(ctx); err != nil {
		t.Fatal(err)
	}
	transport := &http.Transport{DialContext: phone.Dial}
	t.Cleanup(transport.CloseIdleConnections)
	client := &http.Client{Transport: transport}
	address := net.JoinHostPort(strings.TrimSuffix(status.Self.DNSName, "."), "7420")
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+address+"/v1/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("X-CodePet-Test", "untrusted")
	request.Header.Set(loginHeader, "spoofed")
	request.Header.Set("Authorization", "Bearer paired-device")
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil || response.StatusCode != http.StatusOK || string(body) != "event: ping\ndata: {}\n\n" {
		t.Fatalf("unexpected bridge response: %d %q (%v)", response.StatusCode, body, err)
	}

	desktopNode := newNode("codepet-fedc4321")
	if _, err := desktopNode.Up(ctx); err != nil {
		t.Fatal(err)
	}
	desktopLocal, err := desktopNode.LocalClient()
	if err != nil {
		t.Fatal(err)
	}
	desktopTransport := &http.Transport{DialContext: desktopNode.Dial}
	t.Cleanup(desktopTransport.CloseIdleConnections)
	desktop := desktopClientHandler("127.0.0.1:12345", "connector-secret", func(ctx context.Context) (tailnode.MobileStatus, error) {
		return tailnode.ReadMobileStatus(ctx, desktopLocal)
	}, desktopTransport)
	host := strings.TrimSuffix(status.Self.DNSName, ".")
	peers, err := desktopLocal.Status(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(peers.Peer) == 0 {
		t.Fatal("desktop node has no accessible peers")
	}
	listing := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:12345/peers", nil)
	listing.Header.Set(sidecarHeader, "connector-secret")
	found := httptest.NewRecorder()
	desktop.ServeHTTP(found, listing)
	if found.Code != http.StatusOK || !strings.Contains(found.Body.String(), host) || strings.Contains(found.Body.String(), "codepet-phone") {
		t.Fatalf("unexpected desktop peer list: %d %q", found.Code, found.Body.String())
	}

	proxied := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:12345/pc/"+host+"/v1/events", nil)
	proxied.Header.Set(sidecarHeader, "connector-secret")
	proxied.Header.Set("Authorization", "Bearer paired-device")
	connected := httptest.NewRecorder()
	desktop.ServeHTTP(connected, proxied)
	if connected.Code != http.StatusOK || connected.Body.String() != "event: ping\ndata: {}\n\n" {
		t.Fatalf("unexpected desktop bridge response: %d %q", connected.Code, connected.Body.String())
	}
	proxied.Header.Del(sidecarHeader)
	denied := httptest.NewRecorder()
	desktop.ServeHTTP(denied, proxied)
	if denied.Code != http.StatusForbidden {
		t.Fatalf("desktop bridge accepted a request without the loopback secret: %d", denied.Code)
	}
}
