#!/usr/bin/env bash
set -euo pipefail
project_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version="$(node -p "require('$project_dir/manifest.json').version")"
package_version="$(node -p "require('$project_dir/package.json').version")"
if [[ "$version" != "$package_version" ]]; then
  echo "La versión de manifest.json ($version) no coincide con package.json ($package_version)" >&2
  exit 1
fi
dist_dir="$project_dir/dist"
package_dir="$dist_dir/chrome"
firefox_dir="$dist_dir/firefox"
rm -rf "$package_dir" "$firefox_dir"
mkdir -p "$package_dir" "$firefox_dir"
cp "$project_dir/manifest.json" "$package_dir/"
cp -R "$project_dir/content" "$project_dir/icons" "$project_dir/popup" "$project_dir/shared" "$package_dir/"
# El manifest de Firefox es el principal más los ajustes propios de Gecko.
node -e '
  const [base, overrides, out] = process.argv.slice(1);
  const manifest = { ...require(base), ...require(overrides) };
  require("fs").writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n");
' "$project_dir/manifest.json" "$project_dir/manifests/firefox-overrides.json" "$firefox_dir/manifest.json"
cp -R "$project_dir/content" "$project_dir/icons" "$project_dir/popup" "$project_dir/shared" "$firefox_dir/"
(cd "$dist_dir" && rm -f overchat-*.zip twitch-chat-overlay-*.zip)
# zip si está instalado; si no, bsdtar (viene con libarchive).
make_zip() {
  if command -v zip >/dev/null; then (cd "$1" && zip -qr "$2" .)
  else (cd "$1" && bsdtar --format zip -cf "$2" -- *)
  fi
}
make_zip "$package_dir" "$dist_dir/overchat-chrome-v${version}.zip"
make_zip "$firefox_dir" "$dist_dir/overchat-firefox-v${version}.zip"
printf '%s\n' \
  "$package_dir" \
  "$dist_dir/overchat-chrome-v${version}.zip" \
  "$firefox_dir" \
  "$dist_dir/overchat-firefox-v${version}.zip"
