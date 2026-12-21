This directory is for build-time native helper binaries that are generated
locally and intentionally not committed (see `.gitignore`):

- `inkpoint-pdf-exporter` (built by the desktop build/Qt/PDF helper flow)
- `libink_dictation_speech.dylib` (macOS 26+ Swift SpeechAnalyzer dictation backend,
  compiled as a universal dylib by `build.rs` and mapped into
  `Contents/Frameworks`; it is loaded lazily only on macOS 26+)

The bundled local inference runtime (llama-server, its dynamic libraries and
`LICENSE.llama.cpp`) is no longer stored here or shipped inside the desktop
app bundle. Runtime archives are built and published separately by
`.github/workflows/release-local-ai-runtime.yml` via
`scripts/release/build-local-ai-runtime.mjs` and
`scripts/release/publish-local-ai-runtime.mjs`; the distribution worker serves
them from `https://download.jiaqi.im/inkpoint/ai/runtime/`.

The desktop runtime downloader/verifier that consumes `manifest.json` and the
archive hashes lives in the companion PR #379 (`feature/on-demand-local-ai-runtime`).
PR #378 only covers the distribution side; the two PRs must be merged and
released together so the desktop app does not lose local inference.
