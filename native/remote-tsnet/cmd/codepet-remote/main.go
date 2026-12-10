package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"time"

	"codepet.dev/remote/internal/tailnode"
	"tailscale.com/client/local"
)

const (
	loginHeader   = "X-CodePet-Tailnet-Login"
	sidecarHeader = "X-CodePet-Sidecar"
	secretEnv     = "CODEPET_REMOTE_BRIDGE_SECRET"
)

func main() {
	stateDir := flag.String("state-dir", "", "private Tailscale node state directory")
	hostname := flag.String("hostname", "", "CodePet name in Tailscale")
	bridgePort := flag.Int("bridge-port", 0, "CodePet HTTP bridge port on 127.0.0.1")
	flag.Parse()
	if *bridgePort < 1 || *bridgePort > 65535 {
		fmt.Fprintln(os.Stderr, "a valid bridge port is required")
		os.Exit(2)
	}
	secret := os.Getenv(secretEnv)
	_ = os.Unsetenv(secretEnv)
	if len(secret) != 43 {
		fmt.Fprintln(os.Stderr, "a bridge secret is required")
		os.Exit(2)
	}
	// This bundled process signs in interactively. An unrelated tunnel's
	// environment must not silently add the device to a different network.
	for _, name := range []string{"TS_AUTHKEY", "TS_AUTH_KEY", "TS_CONTROL_URL", "TS_CLIENT_SECRET", "TS_CLIENT_ID", "TS_ID_TOKEN", "TS_AUDIENCE"} {
		_ = os.Unsetenv(name)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := run(ctx, *stateDir, *hostname, *bridgePort, secret); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, stateDir, hostname string, bridgePort int, secret string) error {
	node, client, err := tailnode.Start(stateDir, hostname)
	if err != nil {
		return err
	}
	defer node.Close()
	listener, err := node.Listen("tcp", ":7420")
	if err != nil {
		return err
	}
	bridge := &url.URL{Scheme: "http", Host: net.JoinHostPort("127.0.0.1", strconv.Itoa(bridgePort))}
	server := &http.Server{ReadHeaderTimeout: 5 * time.Second, Handler: authenticatedProxy(identityFor(client), secret, bridge)}
	defer server.Close()
	served := make(chan error, 1)
	go func() { served <- server.Serve(listener) }()
	clientListener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	clientAddress := clientListener.Addr().String()
	clientPort := clientListener.Addr().(*net.TCPAddr).Port
	transport := &http.Transport{DialContext: node.Dial, ResponseHeaderTimeout: 15 * time.Second}
	defer transport.CloseIdleConnections()
	readPeers := func(ctx context.Context) (tailnode.MobileStatus, error) {
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		return tailnode.ReadMobileStatus(ctx, client)
	}
	clientServer := &http.Server{
		ReadHeaderTimeout: 5 * time.Second,
		Handler:           desktopClientHandler(clientAddress, secret, readPeers, transport),
	}
	defer clientServer.Close()
	go func() { _ = clientServer.Serve(clientListener) }()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	output := json.NewEncoder(os.Stdout)
	var previous tailnode.Status
	for {
		statusContext, cancel := context.WithTimeout(ctx, 3*time.Second)
		status, err := tailnode.ReadStatus(statusContext, client)
		cancel()
		if err == nil && status != previous {
			if err := output.Encode(struct {
				tailnode.Status
				ClientPort int `json:"clientPort"`
			}{Status: status, ClientPort: clientPort}); err != nil {
				return err
			}
			previous = status
		}
		select {
		case <-ctx.Done():
			return nil
		case err := <-served:
			if errors.Is(err, http.ErrServerClosed) {
				return nil
			}
			return err
		case <-tick.C:
		}
	}
}

func identityFor(client *local.Client) func(context.Context, string) (string, error) {
	return func(ctx context.Context, address string) (string, error) {
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		peer, err := client.WhoIs(ctx, address)
		if err != nil {
			return "", err
		}
		status, err := client.StatusWithoutPeers(ctx)
		if err != nil {
			return "", err
		}
		if status.BackendState != "Running" || status.Self == nil || peer.UserProfile == nil ||
			peer.UserProfile.ID != status.Self.UserID || peer.UserProfile.LoginName == "" {
			return "", errors.New("peer must use the host's Tailscale account")
		}
		return peer.UserProfile.LoginName, nil
	}
}

func authenticatedProxy(identity func(context.Context, string) (string, error), secret string, bridge *url.URL) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		login, err := identity(r.Context(), r.RemoteAddr)
		if err != nil || login == "" {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		proxy := httputil.ReverseProxy{Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(bridge)
			for name := range p.Out.Header {
				if strings.HasPrefix(strings.ToLower(name), "x-codepet-") {
					delete(p.Out.Header, name)
				}
			}
			p.Out.Header.Set(loginHeader, login)
			p.Out.Header.Set(sidecarHeader, secret)
		}}
		proxy.ServeHTTP(w, r)
	})
}
