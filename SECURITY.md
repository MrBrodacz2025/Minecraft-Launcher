# Security Policy

EnderGate is an unofficial Minecraft Java Edition launcher that stores a Microsoft
account session on the user's machine, downloads and executes game files, and
updates itself. Security reports are taken seriously.

## Supported versions

| Version | Supported |
|:--------|:---------:|
| Latest `main` release (`vX.Y.0`) | ✅ |
| `dev` nightly pre-releases (`vX.Y.Z-nightly`) | best effort |
| Older releases | ❌ |

Only the latest published stable release receives security fixes; nightly
pre-releases are development builds and should not be used for daily play.

## Reporting a vulnerability

**Do not open a public issue for security problems.**

Report privately through GitHub Security Advisories:

👉 **https://github.com/MrBrodacz2025/EnderGate/security/advisories/new**

Please include:

- the affected version (from the app or the release tag) and platform,
- a description of the issue and its security impact,
- reproduction steps or a proof of concept (logs are welcome — make sure they
  contain no account tokens or personal data),
- any suggested fix if you have one.

You can expect an acknowledgement on a best-effort basis, normally within
72 hours, and an initial assessment within 7 days. Please give us a reasonable
window to release a fix before public disclosure; coordinated disclosure is
appreciated and reporters are credited in the advisory unless they prefer
otherwise.

## Scope

In scope:

- the launcher application and its source code (`src/main`, `src/services`,
  `src/api`, `src/renderer`, `src/updater`, loaders and mod managers),
- the IPC boundary between renderer and main process, including preload API,
- account/token storage and the Microsoft sign-in flow,
- download integrity, archive extraction and file-system path handling,
- launcher auto-update and the release pipeline (workflows, build config),
- supply-chain issues in production dependencies.

Out of scope:

- Minecraft, Mojang/Microsoft services, and third-party mods or modpacks,
- vulnerabilities in the operating system, Electron runtime bugs that require a
  fixed upstream release (still welcome as a report — we will track the update),
- issues that require physical access, a compromised administrator account, or
  a modified local installation,
- missing hardening headers or scanner findings without a demonstrable impact.

## Security design

The launcher is built around Electron's process separation:

- **Renderer isolation** — `contextIsolation: true`, `sandbox: true`,
  `nodeIntegration: false`; the renderer only talks to the main process through
  the API exposed by `preload.ts`.
- **IPC validation** — every handler validates its parameters with Zod schemas
  (`src/main/ipc-validators.ts`) and rejects calls that do not come from the
  launcher's own top-level frame (`src/main/ipc.ts`).
- **Content Security Policy** — the renderer page disallows remote scripts,
  objects, frames and form submissions.
- **External links** — `shell.openExternal` and `window.open` only accept
  `http:` / `https:` URLs (`src/services/UrlPolicy.ts`); in-window navigation is
  locked to the packaged app. Session permissions (camera, microphone,
  notifications, etc.) are denied.
- **Electron fuses** — `runAsNode`, `NODE_OPTIONS`, the CLI inspector and loading
  the app from outside `app.asar` are disabled; asar integrity validation and
  cookie encryption are enabled.
- **Credential storage** — tokens are encrypted with Electron `safeStorage`
  (DPAPI on Windows, Keychain on macOS, libsecret/kwallet on Linux), with an
  AES-256-GCM fallback when the OS store is unavailable.
- **Download integrity** — game files, mods, modpacks and JDKs are checked
  against hashes published by their source before use; extraction rejects
  zip-slip entries, symlink escapes and unexpected paths
  (`src/services/Integrity.ts`).
- **Launch policy** — Java executables, game directories and JVM arguments are
  validated before `spawn()` (`src/services/PathPolicy.ts`).

## Verifying releases

Every release published by the `release.yml` workflow includes:

- **`SHA256SUMS.txt`** — SHA-256 checksums for all release binaries. Verify with:

  ```bash
  sha256sum -c SHA256SUMS.txt
  ```

- **Build provenance attestations** created by GitHub Actions. Verify a
  downloaded file with the GitHub CLI:

  ```bash
  gh attestation verify <file> --repo MrBrodacz2025/EnderGate
  ```

- **Auto-update metadata** (`latest.yml`, `latest-linux.yml`,
  `latest-linux-arm64.yml`, `latest-mac.yml`) used by `electron-updater`, which
  also verifies the SHA-512 of every downloaded update against the metadata.

Builds are code-signed and notarized when the corresponding repository secrets
are configured by the maintainer (Windows Authenticode; Apple Developer ID +
notarization). If a build is unsigned, your operating system may show a
publisher warning — verify the checksum and attestation above before running it.

## Automated security checks

The repository runs these checks through GitHub Actions:

- **CI** — typecheck, ESLint, unit tests (including security-focused tests for
  path, hash, archive and URL handling), production build, and
  `npm audit --omit=dev --audit-level=high`.
- **CodeQL** — `security-and-quality` analysis on every pull request, every push
  to `main`, and weekly.
- **gitleaks** — secret scanning on every pull request and push.
- **Dependency Review** — fails pull requests that introduce high-severity
  vulnerable dependencies.
- **Scheduled audit** — weekly full `npm audit` report.
- **OpenSSF Scorecard** — supply-chain posture checks published weekly.

## Disclosure policy

We follow coordinated disclosure: a report is handled privately through GitHub
Security Advisories, a fix is prepared and released, and the advisory is
published once users have had a reasonable opportunity to update.
