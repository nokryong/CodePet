package tailnode

import (
	"encoding/json"
	"slices"
	"testing"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
)

func TestSameAccountPeers(t *testing.T) {
	status := &ipnstate.Status{
		BackendState: "Running",
		Self:         &ipnstate.PeerStatus{UserID: 2},
	}
	status.Peer = map[key.NodePublic]*ipnstate.PeerStatus{
		key.NewNode().Public(): {UserID: 2, DNSName: "Work.example.ts.net.", Online: true},
		key.NewNode().Public(): {UserID: 2, DNSName: "home.example.ts.net.", Online: false},
		key.NewNode().Public(): {UserID: 3, DNSName: "other.example.ts.net.", Online: true},
		key.NewNode().Public(): {UserID: 2, DNSName: ""},
	}
	want := []PeerStatus{{Host: "home.example.ts.net", Online: false}, {Host: "work.example.ts.net", Online: true}}
	if got := sameAccountPeers(status); !slices.Equal(got, want) {
		t.Errorf("peers = %+v, want %+v", got, want)
	}

	status.BackendState = "NeedsLogin"
	payload, err := json.Marshal(MobileStatus{Status: nodeStatus(status), Peers: sameAccountPeers(status)})
	if err != nil || string(payload) != `{"state":"NeedsLogin","peers":[]}` {
		t.Errorf("disconnected status = %s, %v", payload, err)
	}
}
