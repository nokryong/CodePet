package tailnode

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsnet"
)

// Status contains the fields that CodePet needs for interactive login and pairing.
type Status struct {
	State   string `json:"state"`
	AuthURL string `json:"authUrl,omitempty"`
	Host    string `json:"host,omitempty"`
	Login   string `json:"login,omitempty"`
}

type PeerStatus struct {
	Host   string `json:"host"`
	Online bool   `json:"online"`
}

type MobileStatus struct {
	Status
	Peers []PeerStatus `json:"peers"`
}

func Start(dir, name string) (*tsnet.Server, *local.Client, error) {
	if dir == "" || name == "" {
		return nil, nil, fmt.Errorf("state directory and device name are required")
	}
	node := &tsnet.Server{Dir: dir, Hostname: name, UserLogf: func(string, ...any) {}}
	client, err := node.LocalClient()
	if err != nil {
		_ = node.Close()
		return nil, nil, err
	}
	return node, client, nil
}

func ReadStatus(ctx context.Context, client *local.Client) (Status, error) {
	status, err := client.StatusWithoutPeers(ctx)
	if err != nil {
		return Status{}, err
	}
	return nodeStatus(status), nil
}

func ReadMobileStatus(ctx context.Context, client *local.Client) (MobileStatus, error) {
	status, err := client.Status(ctx)
	if err != nil {
		return MobileStatus{}, err
	}
	return MobileStatus{Status: nodeStatus(status), Peers: sameAccountPeers(status)}, nil
}

func nodeStatus(status *ipnstate.Status) Status {
	result := Status{State: status.BackendState, AuthURL: status.AuthURL}
	if status.Self != nil && status.BackendState == "Running" {
		result.Host = strings.TrimSuffix(status.Self.DNSName, ".")
		result.Login = status.User[status.Self.UserID].LoginName
	}
	return result
}

func sameAccountPeers(status *ipnstate.Status) []PeerStatus {
	peers := []PeerStatus{}
	if status.BackendState != "Running" || status.Self == nil {
		return peers
	}
	for _, peer := range status.Peer {
		if peer == nil || peer.UserID != status.Self.UserID {
			continue
		}
		host := strings.ToLower(strings.TrimSuffix(peer.DNSName, "."))
		if strings.HasSuffix(host, ".ts.net") {
			peers = append(peers, PeerStatus{Host: host, Online: peer.Online})
		}
	}
	// The Android bridge publishes a status update only when its JSON changes.
	slices.SortFunc(peers, func(a, b PeerStatus) int { return strings.Compare(a.Host, b.Host) })
	return peers
}
