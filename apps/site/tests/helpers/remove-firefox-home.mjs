import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

// macOS adds a deny-delete ACL to special directories under the temporary Firefox home.
export async function removeFirefoxHome(home) {
  if (!home) return;
  await run("/bin/chmod", ["-RN", home]);
  await rm(home, { recursive: true, force: true });
}
