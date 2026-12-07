#!/usr/bin/env bash
set -euo pipefail

probe_dir="$(cd "$(dirname "$0")" && pwd)"
aar="${1:?pass the built Android AAR}"
sdk="${ANDROID_HOME:?point ANDROID_HOME to the SDK}"
tools="$sdk/build-tools/35.0.0"
android_jar="$sdk/platforms/android-35/android.jar"
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT

unzip -q "$aar" classes.jar 'jni/*' -d "$stage"
mv "$stage/jni" "$stage/lib"
mkdir -p "$stage/classes" "$stage/dex"
javac --release 8 -classpath "$android_jar:$stage/classes.jar" -d "$stage/classes" "$probe_dir/Probe.java"
jar cf "$stage/probe.jar" -C "$stage/classes" .
"$tools/d8" --min-api 26 --lib "$android_jar" --output "$stage/dex" "$stage/probe.jar" "$stage/classes.jar"
"$tools/aapt2" link --manifest "$probe_dir/AndroidManifest.xml" -I "$android_jar" -o "$stage/base.apk"
jar uf "$stage/base.apk" -C "$stage/dex" classes.dex -C "$stage" lib
"$tools/zipalign" -f 4 "$stage/base.apk" "$stage/aligned.apk"
keytool -genkeypair -keystore "$stage/probe.p12" -storepass android -keypass android \
  -alias androiddebugkey -keyalg RSA -keysize 2048 -dname 'CN=CodePet Remote Probe' -validity 1
"$tools/apksigner" sign --ks "$stage/probe.p12" --ks-pass pass:android \
  --out "$stage/probe.apk" "$stage/aligned.apk"

adb install -r "$stage/probe.apk"
result="$(adb shell am instrument -w app.codepet.remoteprobe/.Probe | tr -d '\r')"
printf '%s\n' "$result"
grep -Fxq 'INSTRUMENTATION_RESULT: codepet_probe=NeedsLogin' <<< "$result"
grep -Fxq 'INSTRUMENTATION_CODE: -1' <<< "$result"
