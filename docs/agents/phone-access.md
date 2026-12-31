# Phone Access from the CLI

Files: `bin/phone-access-launch.cjs`, `bin/pi-web.cjs`, `packaging/phone-access/`.

`pi-web --phone-access` (or `PI_WEB_PHONE_ACCESS=1`) runs the EasyTier tunnel
that lets a phone reach this server from any network. Upstream ships the same
helper inside its macOS and Windows apps and in neither the npm package nor
Docker; here the CLI carries it and the npm tarball ships it
(`package.json` → `files`). The security model — no TUN, the TLS gate the app
pins, the one-time login code, why a password is mandatory — is upstream's
[ADR 0010](../adr/0010-phone-access.md), kept as written; this note is what
differs.

## The launcher's half

`bin/pi-web.cjs` starts the helper next to the server it spawns and ends it
with the server; the checks and the environment come from
`bin/phone-access-launch.cjs`:

- **Refused before anything starts.** No `PI_WEB_PASSWORD`, or `--port 0`, and
  the launcher exits with the reason: a tunnel connection arrives from
  `127.0.0.1` like the owner's own browser, and a tunnel to a port nobody can
  name is no tunnel.
- **easytier-core** comes from `PI_WEB_PHONE_CORE`, else this package's
  `packaging/easytier/easytier-core`, else `PATH`. A named file that is not
  there is an error, not a silent PATH lookup. `packaging/easytier/fetch.sh
  <macos|windows> <arm64|x64> <work dir> packaging/easytier` fills that copy
  from the pinned release and checks its SHA-256; the fetched binary is
  ignored by git.
- **The page's language** follows `PI_WEB_PHONE_LANG` (`en`, `zh-Hans` or
  `zh-Hant`; another value means English), else the system's
  `LC_ALL`/`LANG`: Simplified or Traditional Chinese, English otherwise.
  `packaging/locales/<lang>.lproj/Localizable.strings` holds only the setup
  page's keys; upstream's copy also carries the desktop menus, which this fork
  has none of. `node packaging/locales/strings.mjs` (and a test in
  `lib/phone-access-launch.test.mjs`) keeps every table level with the page.
- **State** lives at `<agentDir>/pi-web/phone-access/`: `network.json` (the
  network's key and the gate's, owner-only) and `phone-access.log`.
- The helper's one stdout line, `setup <url>`, is printed as
  `Phone access setup page: <url>`; its stderr lines are the user's, as
  upstream's menu dialogs were.

## The helper's half

`packaging/phone-access/main.mjs` and its parts (`gate.mjs`, `login.mjs`,
`network.mjs`, `page.mjs`) are upstream's, environment-driven and unchanged
apart from comments. They run under Bun, like everything here: the launcher
spawns them with `process.execPath`, and the three upstream `node:test` files
run unchanged under `bun test` (the hand-rolled gate certificate, the TLS
gate, the fake easytier-core and the spawned helper all work as-is under Bun).
`qrcode-generator`, which `page.mjs` imports, is a runtime dependency here
(upstream only needs it at desktop-bundle build time) so the npm tarball
carries it.

A launcher killed with `SIGKILL` cannot stop what it started: the helper and
its `easytier-core` may outlive it until killed by hand. `SIGINT`/`SIGTERM`
and a server exit end both.

Upstream's `packaging/phone-access/e2e.mjs` is not adopted: it drives the
assembled desktop bundle with a real `easytier-core` and its public nodes. The
unit tests and the launcher tests are the gate here. `packaging/easytier/`
keeps the release pin, the licenses and `fetch.sh`;
`packet-stub/` is the Windows stand-in for Npcap's `Packet.dll` that
`easytier-core.exe` links against — see `fetch.sh` before shipping a Windows
answer.
