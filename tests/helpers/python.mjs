/**
 * Runs a Python 3 script from a test. `python3` alone is not enough: on Windows that name is often
 * a Microsoft Store stub that exits 9009, and the real interpreter is `python` or `py -3`.
 */
import { spawnSync } from "node:child_process";

const CANDIDATES = [["python3"], ["python"], ["py", "-3"]];
let found;

function findPython() {
  found ??= CANDIDATES.find(
    ([cmd, ...pre]) => spawnSync(cmd, [...pre, "-c", "import sys; sys.exit(sys.version_info[0] != 3)"]).status === 0
  );
  if (!found) throw new Error(`Python 3 is needed for this test; tried ${CANDIDATES.map((c) => c.join(" ")).join(", ")}`);
  return found;
}

export function runPython(args, options = {}) {
  const [cmd, ...pre] = findPython();
  // UTF-8 mode: the scripts print characters that a Windows code page cannot encode.
  return spawnSync(cmd, [...pre, "-X", "utf8", ...args], { encoding: "utf-8", timeout: 60000, ...options });
}
