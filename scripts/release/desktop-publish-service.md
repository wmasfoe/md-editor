# Inkpoint desktop production publish service

`publish-desktop-downloads.mjs` requires `DOWNLOAD_CENTER_URL=https://downloads.jiaqi.im`. It sends the production publish Bearer token only to `https://downloads-publish.lijq1103.workers.dev`. Requests reject redirects. The updater and installer scripts continue to use `https://download.jiaqi.im/inkpoint/desktop/` for their public asset URLs.

Before registration, the script posts `{version, channel, probes}` to `/api/publish/inkpoint/desktop-preflight`. The probes are original filenames for the DMG, x64 installer and signed updater payloads, deduplicated in first-seen order. A literal `+` stays in the JSON filename. The service encodes each path segment when making the corresponding HEAD request.

The service authenticates and checks the version through the downloads Worker binding with the existing GET preflight. After that check succeeds, it reads the release catalogs from `downloads.jiaqi.im` and `download.jiaqi.im`, the legacy updater manifest, and the candidate HEAD responses through the binding. The public reads carry no publish token. The response includes `app`, `category`, `version`, `channel`, `state` and the source JSON as `catalog`, `legacyCatalog` and `updater`. The `visibleFiles` array contains the filenames with HTTP 200 HEAD responses. HTTP 404 means a file is absent. Any other HEAD status fails preflight.

The script validates the response and checks any same-version public evidence against the independently fetched GitHub release for the same tag and the SHA-256 of the local artifacts. It verifies updater signatures before making requests. The SDK still registers with `POST /api/publish/inkpoint/releases`, uploads directly to the registered R2 URLs, then completes with a bodyless `POST /api/publish/inkpoint/releases/{id}/complete`. An interrupted upload can resume the same draft. Staging uses its original GET preflight and staging origin.

Run the local simulation with `node --test scripts/release/publish-desktop-downloads.test.mjs`. It uses synthetic artifacts signed with temporary keys and sends requests to a loopback server.
