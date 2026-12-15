# Embedded CodePet connection

This Go module supplies the desktop sidecar and the Android client library. It
uses a separate Tailscale node per installation. User approval happens in the
system browser through Tailscale; the node's state directory must be private to
the application.

## Build

Use the Go version from `go.mod`. For Android, the build also uses JDK 17, Android
SDK API 35, and NDK `28.2.13676358`.

From this directory:

```sh
go test -tags ts_omit_logtail ./...
go build -tags ts_omit_logtail -trimpath -o codepet-remote ./cmd/codepet-remote
```

To verify the TCP and HTTP path between two real embedded nodes using a local
test control plane and relay:

```sh
go test -tags ts_omit_logtail,codepet_remote_integration -run TestEmbeddedNodesReachBridge ./cmd/codepet-remote
```

For the Android build, put `GOBIN` (or Go's default binary directory) on `PATH`,
point `ANDROID_HOME` at the Android SDK, and point `ANDROID_NDK_HOME` at the NDK.

```sh
go install golang.org/x/mobile/cmd/gobind golang.org/x/mobile/cmd/gomobile
gomobile bind '-target=android/arm64,android/amd64' -androidapi=26 -tags=ts_omit_logtail '-javapkg=app.codepet.remote' -o codepet-remote.aar ./mobile
```

Build the AAR from the same checkout as the APK. The APK builder uses
`native/remote-tsnet/codepet-remote.aar` unless you specify `--aar` or
`CODEPET_REMOTE_AAR`. Before publishing, set `CODEPET_ANDROID_TEST_APK` to
the signed APK and run `node --test test/android-remote-apk.test.js` from
the repository root. This checks both packaged proxy libraries for the
methods needed to save room settings and delete memories.

On Windows, the desktop output should be named `codepet-remote.exe`. The AAR
includes the production ARM64 ABI and the x86-64 ABI for emulator verification.
Release builds omit the Tailscale diagnostic log uploader so interactive sign-in
URLs do not reach that channel.
`npm run dist` builds and bundles the desktop binary automatically. For a
development session, set `CODEPET_REMOTE_SIDECAR` to the absolute path of the
locally built executable before starting CodePet.
The sidecar and AAR interfaces are defined in the
[remote protocol](../../docs/remote/protocol.md#embedded-connection-interface).
