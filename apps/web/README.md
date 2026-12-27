# @md-editor/web

The Inkpoint Web Playground: the editor running in a browser, with nothing to install. It is built with [Vite 6](https://vitejs.dev/) and [React 19](https://react.dev/), uses the same renderer, UI and syntax plugins as the desktop app, and is served at `/playground` on the website.

## How it stores things

- **Folder files.** In browsers that support the File System Access API, "Open Local Folder" lets you create, delete and save files directly in the selected folder. Pasted images are written there too. Other browsers cannot open a folder.
- **Creating files.** Inkpoint rejects names that already exist.
- **Renaming files and folders.** Choose **Rename** for instructions. The browser cannot guarantee that moving an item will leave existing files intact. Inkpoint keeps the original in place and makes no copy, save or download. If you have unsaved edits, use **Export Markdown** first. Rename the item in your system file manager, refresh the folder and reopen the renamed file. Until you reopen it, Save still uses the original file handle. If the next save detects that the original has changed or cannot be verified, writing stops. Export your edits and reopen the file to review it.
- **Single files.** If you open a file with the browser's file picker and grant write access, Save (Ctrl+S or Cmd+S) writes back to that exact file, even if the open folder contains a file with the same name.
- **Save confirmation.** For both folder and single files, Save clears the modified marker only after the browser confirms the write for that document and revision. Later edits and changes to another document stay marked. If you cancel, deny access or the browser cannot confirm the write, your changes stay marked.
- **Recovering a failed save.** Reopen the file in the same tab. If the browser verifies its identity and the file still matches the original disk contents, the editor can restore the latest failed save as modified. A verified read matching the saved text clears the recovery record. Newer input takes precedence. If the file changed or its identity is uncertain, the editor keeps the disk version separate from the failed text.
- **Unsaved copies.** Open the notice at the bottom of the editor and choose **Export copy** for the original file name and save number. This downloads a separate Markdown file without changing the editor or writing to the original file. Copies live only in memory. Export before reloading or closing the tab.
- **Browser drafts.** Edits to an untitled draft are saved automatically in `localStorage` under `md-editor:web:draft`. If your browser imports a file without a file handle, Save stores a local draft and leaves the original file and modified marker untouched. Settings and AI configuration also use `localStorage`.
- **Export.** "Export Markdown" downloads a separate `.md` copy and leaves the modified marker unchanged. You can also copy Markdown to the clipboard.

The first time a page opens with no saved draft it shows a showcase document, in the current interface language (`src/presets/showcase.ts`).

## Differences from the desktop app

- Cloud AI providers only. There is no local model (`allowLocal: false`).
- No Quick Look, no auto-update and no external plugin install, which need the desktop shell. `src/plugin-preview/` is a separate page for trying a plugin from a GitHub release in the browser.

## Development

```bash
pnpm dev:web                                  # Vite on http://localhost:5174/playground/
pnpm build:web                                # writes apps/web/dist
pnpm --filter @md-editor/web preview          # serve the build locally
pnpm --filter @md-editor/web test             # unit tests
pnpm --filter @md-editor/web typecheck
pnpm --filter @md-editor/web test:browser     # Playwright
```

The base path is `/playground/` and can be changed with `VITE_BASE_PATH`.

## Deploy

```bash
pnpm release:web
```

This builds locally and deploys the result to Vercel production. Git pushes do not deploy it (`vercel.json` turns that off).
