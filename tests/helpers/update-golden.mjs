/** Rewrites the golden files. A script, because `VAR=1 command` does not work in the shell npm uses on Windows. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const test = fileURLToPath(new URL("../golden-file.test.mjs", import.meta.url));
const r = spawnSync(process.execPath, ["--test", test], { stdio: "inherit", env: { ...process.env, UPDATE_GOLDEN: "1" } });
process.exitCode = r.status ?? 1;
