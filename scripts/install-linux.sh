#!/usr/bin/env bash
# Install the built app separately so moving the checkout cannot break running chats.
set -euo pipefail
cd "$(dirname "$0")/.."

app="$HOME/.local/opt/pi-desktop"
applications="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$HOME/.local/opt" "$HOME/.local/bin" "$applications"
if [[ -e "$app" && ! -f "$app/.pi-desktop-install" ]]; then
  echo "Refusing to replace an unmanaged directory at $app" >&2
  exit 1
fi

stage=$(mktemp -d "$app.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cp -a --parents LICENSE package.json bin/pi-gna.mjs out resources native/computer-use-linux \
  src/main/command.ts src/shared "$stage/"
# pnpm links Electron into the checkout. Copy the actual runtime.
mkdir "$stage/node_modules"
cp -aL node_modules/electron "$stage/node_modules/"
test -x "$stage/node_modules/electron/dist/electron"
test -s "$stage/out/main/index.js"
touch "$stage/.pi-desktop-install"
if [[ -d "$app" ]]; then
  mv -T --exchange "$stage" "$app"
else
  mv -T "$stage" "$app"
fi

ln -sfnT "$app/bin/pi-gna.mjs" "$HOME/.local/bin/pi-gna"
cat > "$applications/pi-gna.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Pi Desktop
Comment=Chat with Pi or work in a project
Exec=/usr/bin/env -u PI_OFFLINE /usr/bin/node "$app/bin/pi-gna.mjs" --class=pi-gna
Path=$HOME
Icon=$app/resources/icon.png
Terminal=false
StartupWMClass=pi-gna
Categories=Development;
DESKTOP
