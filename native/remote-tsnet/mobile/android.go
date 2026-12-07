//go:build android

package mobile

// Register Android's supported interface discovery and DNS instead of relying
// on route netlink sockets, which ordinary Android apps cannot open.
import _ "tailscale.com/feature/androidbin"
