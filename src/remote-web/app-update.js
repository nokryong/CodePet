(function attachRemoteAppUpdate(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteAppUpdate = api;
})(globalThis, () => {
  const downloadRoot = "https://github.com/nokryong/CodePet/releases/download/";

  function parseVersion(version) {
    const match = /^v?(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})(?:-([0-9A-Za-z.-]+))?$/.exec(version);
    return match && { parts: match.slice(1, 4).map(Number), prerelease: Boolean(match[4]) };
  }

  function compareVersions(a, b) {
    for (let index = 0; index < 3; index++) {
      if (a.parts[index] !== b.parts[index]) return a.parts[index] - b.parts[index];
    }
    return Number(b.prerelease) - Number(a.prerelease);
  }

  function selectAndroidUpdate(currentVersion, releases) {
    const installed = parseVersion(currentVersion);
    if (!installed || !Array.isArray(releases)) return { status: "unavailable" };
    let newest = installed;
    let version = null;
    for (const release of releases) {
      if (!release || release.draft || release.prerelease || typeof release.tag_name !== "string") continue;
      const next = parseVersion(release.tag_name);
      if (!next || next.prerelease || compareVersions(next, newest) <= 0) continue;
      const stableVersion = next.parts.join(".");
      if (release.tag_name !== `v${stableVersion}`) continue;
      const name = `CodePet-Remote-${stableVersion}.apk`;
      const url = `${downloadRoot}${release.tag_name}/${name}`;
      if (!Array.isArray(release.assets) || !release.assets.some(asset =>
        asset?.name === name && asset.state === "uploaded" && asset.size > 0 && asset.browser_download_url === url)) continue;
      newest = next;
      version = stableVersion;
    }
    return version ? { status: "available", version } : { status: "up-to-date" };
  }

  return { selectAndroidUpdate };
});
