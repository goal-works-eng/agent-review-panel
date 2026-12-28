/**
 * Skill contract tests: places where two parts of the shipped text must agree.
 *
 * SKILL.md instructs the orchestrator; references/prompt-templates.md is what the agents receive.
 * Each test here covers a disagreement that once shipped, such as a gate that required a file
 * budget mode never writes, or a judge told to read results nobody saved.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(resolve(ROOT, p), "utf-8");
const skill = read("skills/agent-review-panel/SKILL.md");
const templates = read("skills/agent-review-panel/references/prompt-templates.md");
const integrator = read("skills/plan-review-integrator/SKILL.md");
const version = JSON.parse(read(".claude-plugin/plugin.json")).version;

/** The text from one marker up to the next; fails if either is missing, so no test passes on nothing. */
function between(text, start, end) {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `not found: ${start}`);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to > from, `not found after ${start}: ${end}`);
  return text.slice(from, to);
}

describe("phases and models", () => {
  it("the overview, the section headings and the README list the same phases", () => {
    const overview = between(skill, "## Process Overview", "## Phase 1: Setup");
    const inOverview = new Set([...overview.matchAll(/^\s*Phase (\d+(?:\.\d+)?):/gm)].map((m) => m[1]));
    const inHeadings = new Set([...skill.matchAll(/^#{2,3} Phase (\d+(?:\.\d+)?):/gm)].map((m) => m[1]));
    const inReadme = [...read("README.md").matchAll(/^\|[^|]*\| \*{0,2}(\d+(?:\.\d+)?)\*{0,2} \|/gm)].map((m) => m[1]);
    for (let n = 1; n <= 16; n++) {
      for (const [where, set] of [["overview", inOverview], ["headings", inHeadings], ["README", new Set(inReadme)]]) {
        assert.ok(set.has(String(n)), `Phase ${n} is missing from the ${where}`);
      }
    }
  });

  it("no pre-v2.11 phase number survives in the templates", () => {
    assert.doesNotMatch(templates, /\((2\.5|4\.\d+b?)\)|"4\.8b"|2\.5, 3/);
    assert.doesNotMatch(skill, /\(4\.\d+\)/);
  });

  it("every agent launch in the Workflow recipe names its model", () => {
    const recipe = between(skill, "```js\n// 1.", "\n```");
    const launches = recipe.match(/\bagent\(/g).length;
    assert.equal(launches, 5);
    assert.equal(recipe.match(/model: 'opus'/g)?.length, launches);
  });
});

describe("debate detection", () => {
  it("in the Workflow recipe only the debate stage writes the file that proves a debate", () => {
    const review = between(skill, "// 1. Independent reviews", "// 2. Debate round 1");
    const debate = between(skill, "// 2. Debate round 1", "// 3. MANDATORY");
    assert.match(review, /state\/reviewer_\$\{p\.key\}_phase_3\.md/);
    assert.doesNotMatch(review, /_phase_5_/);
    assert.match(debate, /state\/reviewer_\$\{p\.key\}_phase_5_round1\.md/);
  });

  it("a new panel does not inherit state files, and moves only its own", () => {
    const section = between(skill, "### Output and State Directories", "### Review Mode Detection");
    assert.match(section, /move those, and nothing else in the folder/);
    assert.match(section, /Do not delete them/);
  });

  it("states one order for the banners", () => {
    assert.doesNotMatch(skill, /AFTER the COMPRESSED RUN block/);
    assert.match(skill, /FIRST, above the COMPRESSED RUN block/);
    assert.match(skill, /render NO-DEBATE first/);
  });
});

describe("state files", () => {
  const gate = between(skill, "## Phase 13.5: Pre-Judge Verification Gate", "**For each required file");

  it("the pre-judge gate does not require files that budget mode never writes", () => {
    for (const file of ["phase_8_audit", "phase_10_claim_verification", "phase_11_severity_verification"]) {
      assert.match(gate, new RegExp(`\`${file}\\.md\`.*Replaced by \`phase_8_10_11_verification\\.md\``), file);
    }
    assert.match(gate, /_phase_4\.md`.*Not required/);
  });

  it("the gate allows Phase 11 to be skipped, as the edge cases say it is", () => {
    assert.match(skill, /\*\*No P0\/P1 findings:\*\* Skip Phases 9 and 11/);
    assert.match(gate, /phase_11_severity_verification\.md`.*Only if the panel raised a P0 or P1/);
  });

  it("everything the judge is told to weigh has a file, written in SKILL.md and listed for the judge", () => {
    const judge = between(templates, "## Phase 14: Supreme Judge Prompt", "You are the Supreme Judge.");
    const layout = between(skill, "**Single-run layout**", "**Multi-run layout");
    for (const file of [
      "phase_8_audit.md",
      "phase_9_commands.md",
      "phase_10_claim_verification.md",
      "phase_11_severity_verification.md",
      "phase_13_point_<N>.md",
    ]) {
      assert.ok(judge.includes(file), `judge prompt: ${file}`);
      assert.ok(layout.includes(file), `layout: ${file}`);
    }
    assert.ok(judge.includes("phase_8_10_11_verification.md"));
    assert.match(between(templates, "## Phase 13: Verification Agent Prompt", "## Phase 14"), /phase_13_point_\{N\}\.md/);
  });

  it("{skill_dir} is the folder that holds references/, as the launch prompt uses it", () => {
    assert.match(skill, /\{skill_dir\}\/references\/prompt-templates\.md/);
    assert.doesNotMatch(skill, /`\{skill_dir\}` → the absolute path to the skill's `references\/`/);
  });
});

describe("untrusted text", () => {
  it("the document boundary carries a code the document cannot know", () => {
    assert.match(templates, /DOCUMENT START \{boundary_code\}/);
    assert.match(templates, /DOCUMENT END \{boundary_code\}/);
  });

  it("reviewer commands are checked for shell operators and paths before they run", () => {
    const phase9 = between(skill, "## Phase 9: Verification Command Execution", "## Phase 10");
    assert.match(phase9, /outside single quotes it has none of `;` `&` `\|` `<` `>` `\$` `"` `\\`, a backtick or a newline/);
    assert.match(phase9, /every path is inside the reviewed project/);
  });

  it("the HTML spec escapes every field, and its escapeHtml works", () => {
    const section = between(templates, "**g. Escape every field", "**h. Size budget.**");
    assert.match(section, /write every `<` inside a string as `\\u003c`/);
    const code = section.match(/ {2}function escapeHtml[\s\S]+?\n {2}\}/)[0];
    const escapeHtml = new Function(`${code}; return escapeHtml;`)();
    assert.equal(escapeHtml(`<img src="x" onerror='a&b'>`), "&lt;img src=&quot;x&quot; onerror=&#39;a&amp;b&#39;&gt;");
    assert.equal(escapeHtml(null), "");
  });
});

describe("HTML report", () => {
  it("the footer the HTML agent reads carries the plugin version", () => {
    assert.equal(templates.match(/^"Generated by Agent Review Panel v(\d+\.\d+\.\d+) ·/m)?.[1], version);
  });

  it("the ten card sections are the same, in the same order, in SKILL.md and in the spec", () => {
    const inSkill = [...between(skill, "10-section accordion (each section", "Empty sections render").matchAll(/^\s+\d+\. \S+ \*\*(.+?)\*\*/gm)];
    const inSpec = [...between(templates, "The 10 sections render in this fixed order", "**Placeholder rule:**").matchAll(/^\*\*\d+\. \S+ (.+?)\*\*/gm)];
    const names = (matches) => matches.map((m) => m[1].toLowerCase());
    assert.equal(inSkill.length, 10);
    assert.deepEqual(names(inSpec), names(inSkill));
  });

  it("the HTML schema accepts every epistemic label the report may use", () => {
    const labels = skill.match(/^Epistemic labels: (.+)$/m)[1].match(/\[[A-Z-]+\]/g);
    assert.ok(labels.length >= 12);
    const schema = between(templates, "- epistemicLabels:", "- defectType:");
    for (const label of [...labels, "[COMPRESSED]", "[NO-DEBATE]"]) assert.ok(schema.includes(`"${label}"`), label);
  });

  it("card ids and deep links use one form", () => {
    assert.match(templates, /- id: "AI-\{N\}"/);
    for (const text of [skill, templates, read("README.md")]) assert.doesNotMatch(text, /issue-A\d|targetId: "A\d/);
  });
});

describe("modes and hand-off", () => {
  it("reviewers in Assessment mode get instructions for it", () => {
    const phase3 = between(templates, "## Phase 3: Independent Reviewer Prompt", "## Phase 4");
    for (const mode of ["Precise", "Exhaustive", "Mixed", "Assessment"]) assert.ok(phase3.includes(`{If ${mode}:}`), mode);
  });

  it("plan-review-integrator knows every severity and epistemic label the panel emits", () => {
    const contract = between(integrator, "## Upstream Schema Contract", "**Graceful degradation:**");
    const labels = skill.match(/^Epistemic labels: (.+)$/m)[1].match(/\[[A-Z-]+\]/g);
    for (const label of [...labels, "[COMPRESSED]", "[NO-DEBATE]"]) assert.ok(contract.includes(`\`${label}\``), label);
    for (const severity of ["P0", "P1", "P2", "P3"]) assert.ok(contract.includes(`\`${severity}\``), severity);
  });
});

describe("codebase state check", () => {
  const snippet = between(skill, "   # 1. Branch, and whether", "   ```").replace(/^ {3}/gm, "");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const unixOnly = process.platform === "win32" && "which bash a Windows process finds varies; use WSL";

  function inRepo(setup) {
    const dir = mkdtempSync(join(tmpdir(), "state-"));
    const script = `set -e
      g() { git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false "$@"; }
      git init -q -b topic repo; cd repo; g commit -q --allow-empty -m base
      ${setup}
      set +e
      ${snippet}`;
    const r = spawnSync("bash", ["-c", script], { cwd: dir, env, encoding: "utf-8", timeout: 30000 });
    rmSync(dir, { recursive: true, force: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  }
  const aheadOn = (ref) => `git checkout -q -b tmp; g commit -q --allow-empty -m merged-later; git update-ref refs/remotes/${ref} HEAD; git checkout -q topic`;

  it("counts what was merged when origin/HEAD is not set, on main or master", { skip: unixOnly }, () => {
    for (const ref of ["origin/main", "origin/master"]) {
      const out = inRepo(aheadOn(ref));
      assert.match(out, new RegExp(`branch=topic worktree=no default=${ref} behind=1`));
      assert.match(out, /merged-later/);
    }
  });

  it("says unknown, not zero, when there is no remote branch to compare with", { skip: unixOnly }, () => {
    assert.match(inRepo(""), /default=none behind=unknown/);
  });

  it("recognises a linked worktree", { skip: unixOnly }, () => {
    assert.match(inRepo("git worktree add -q ../linked -b other; cd ../linked"), /branch=other worktree=yes/);
  });
});
