This directory is for build-time native helper binaries that are generated
locally and intentionally not committed (see `.gitignore`):

- `inkpoint-pdf-exporter` (built by the desktop build/Qt/PDF helper flow)

The bundled local inference runtime (llama-server, its dynamic libraries and
`LICENSE.llama.cpp`) is no longer stored here or shipped inside the desktop
app bundle. The desktop app downloads the matching runtime archive on demand
after the user opts into local inference, verifying `manifest.json` against
its Tauri minisign signature and each archive/file against the manifest
hashes.

Runtime archives are built and published separately by
`.github/workflows/release-local-ai-runtime.yml` via
`scripts/release/build-local-ai-runtime.mjs` and
`scripts/release/publish-local-ai-runtime.mjs`; the distribution worker serves
them from `https://download.jiaqi.im/inkpoint/ai/runtime/`.
