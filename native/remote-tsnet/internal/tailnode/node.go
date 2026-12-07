package tailnode

import (
	"context"
	"fmt"
	"strings"

	"tailscale.com/client/local"
	"tailscale.com/tsnet"
)

// Status contains the fields that CodePet needs for interactive login and pairing.
type Status struct {
	State   string `json:"state"`
	AuthURL string `json:"authUrl,omitempty"`
	Host    string `json:"host,omitempty"`
	Login   string `json:"login,omitempty"`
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
	result := Status{State: status.BackendState, AuthURL: status.AuthURL}
	if status.Self != nil && status.BackendState == "Running" {
		result.Host = strings.TrimSuffix(status.Self.DNSName, ".")
		result.Login = status.User[status.Self.UserID].LoginName
	}
	return result, nil
}
