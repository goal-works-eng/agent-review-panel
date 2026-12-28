#!/usr/bin/env bash
#
# release-check.sh — pre-release doc-drift detector
#
# Motivation: between v2.16.2 and v2.16.5, four consecutive releases shipped
# without sweeping README / CHANGELOG / ROADMAP / HOW_WE_BUILT_THIS for stale
# version strings, stale slash commands, and stale marketplace names. A
# self-review panel on the repo (2026-04-19) surfaced 3 P0 doc contradictions
# that every one of those releases could have caught with grep.
#
# This script should be run BEFORE bumping plugin.json to the next version,
# or as a CI check on release branches. It asserts:
#   1. The current slash-command form (`/<plugin>:<skill>`) is not contradicted
#      anywhere in the user-facing docs.
#   2. The current marketplace name in `.claude-plugin/marketplace.json` is not
#      contradicted by any "marketplace name is X" callout.
#   3. The test-count claim in README matches the actual `npm test` output.
#   4. The canonical version in `.claude-plugin/plugin.json` matches the version
#      strings in SKILL.md h1, SKILL.md HTML footer instruction, package.json,
#      eval-suite.json, prompt-templates.md HTML footer, and marketplace.json entries.
#   5. The latest version row exists in ROADMAP.md version table.
#
# Exit 0 on pass, 1 on any failure. Prints every failing assertion.
#
# Usage:
#   bash scripts/release-check.sh
#   # or as CI: add to .github/workflows/test.yml
#
# v3.0+ paths: post-PR-33 single-plugin layout — plugin.json at repo root,
# skills under skills/<name>/. The original PR #32 version of this script
# read from plugins/agent-review-panel/.../ — those paths were collapsed
# when the marketplace was reduced to one plugin.

set -eo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

FAIL=0

fail() {
  echo "❌ FAIL: $*"
  FAIL=1
}

pass() {
  echo "✅ $*"
}

# --- 1. Canonical facts (single source of truth) -----------------------------

CANON_VERSION="$(grep -E '"version"' .claude-plugin/plugin.json | head -1 | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')"
PLUGIN_NAME="$(grep -E '"name"' .claude-plugin/plugin.json | head -1 | sed -E 's/.*"name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')"
MARKETPLACE_NAME="$(grep -E '"name"' .claude-plugin/marketplace.json | head -1 | sed -E 's/.*"name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')"

echo "Canonical version:       $CANON_VERSION"
echo "Canonical plugin name:   $PLUGIN_NAME"
echo "Canonical marketplace:   $MARKETPLACE_NAME"
echo ""

# --- 2. Slash-command consistency --------------------------------------------

CORRECT_SLASH="/${PLUGIN_NAME}:agent-review-panel"

# Flag any slash command in README that uses a plugin prefix other than the
# current canonical one. We extract every "/<word>:agent-review-panel" hit and
# compare against CORRECT_SLASH.
STALE_HITS=$(grep -nE '/[a-z0-9-]+:agent-review-panel' README.md 2>/dev/null \
  | grep -v "$CORRECT_SLASH" || true)
if [ -n "$STALE_HITS" ]; then
  fail "README.md contains slash commands that don't match canonical '$CORRECT_SLASH':"
  echo "$STALE_HITS" | sed 's/^/    /'
else
  pass "Slash commands in README.md consistent with '$CORRECT_SLASH'"
fi

# --- 3. Marketplace-name callout consistency ---------------------------------
#
# Two-way invariant (added v3.0.x): the README must contain a stable HTML-comment
# marker around the marketplace-name callout. The marker exists so that deletion
# of the callout fails CI rather than silently neutering this lint. (See review
# panel verdict 2026-04-27 — a previous proposal would have deleted the callout
# without notice; the value-disagreement check below would have continued to pass
# because the grep returns empty when the string is absent.)

MARKER_OPEN="<!-- release-check:marketplace-name-callout"
MARKER_CLOSE="<!-- /release-check:marketplace-name-callout"

if grep -qF "$MARKER_OPEN" README.md && grep -qF "$MARKER_CLOSE" README.md; then
  pass "Marketplace-name callout marker present in README.md"
else
  fail "README.md is missing the release-check:marketplace-name-callout marker pair. Either restore the callout (with both opening and closing markers) or update this script to remove the invariant. See lines around the README's '@<marketplace-name>' callout."
fi

# Look for "marketplace name is X" claims that disagree with actual marketplace.json name
BAD_CALLOUTS=$(grep -n "marketplace name is" README.md HOW_WE_BUILT_THIS.md 2>/dev/null \
  | grep -v "marketplace name is \`${MARKETPLACE_NAME}\`" \
  | grep -v "^$" || true)

if [ -n "$BAD_CALLOUTS" ]; then
  fail "README/HOW_WE_BUILT_THIS contains 'marketplace name is ...' callouts that disagree with marketplace.json ('${MARKETPLACE_NAME}'):"
  echo "$BAD_CALLOUTS" | sed 's/^/    /'
else
  pass "Marketplace-name callouts consistent with '$MARKETPLACE_NAME'"
fi

# --- 4. Test-count consistency -----------------------------------------------

if command -v node >/dev/null 2>&1 && [ -f package.json ]; then
  if TEST_OUTPUT=$(npm test 2>&1); then
    pass "npm test passes"
  else
    fail "npm test does not pass. Run it on its own to see why."
  fi
  # Node prints "# tests N" (TAP) or "ℹ tests N" (spec), depending on its version. Reading only the
  # first made this whole check disappear, without a word, on newer versions. Both marks are spelled
  # out because Unicode counts "ℹ" as a letter, so [^[:alnum:]] does not match it in a UTF-8 locale.
  ACTUAL_TESTS=$(printf '%s\n' "$TEST_OUTPUT" | sed -nE 's/^(#|ℹ) tests ([0-9]+)[[:space:]]*$/\2/p' | tail -1)
  if [ -z "$ACTUAL_TESTS" ]; then
    fail "could not read the number of tests from npm test, so README's claim was not checked"
  else
    README_CLAIMS=$(grep -oE '[0-9]+ tests' README.md | sort -u || true)
    WRONG_CLAIMS=$(echo "$README_CLAIMS" | grep -v "^${ACTUAL_TESTS} tests$" || true)
    if [ -z "$README_CLAIMS" ]; then
      fail "README.md no longer states the number of tests ('N tests')"
    elif [ -n "$WRONG_CLAIMS" ]; then
      fail "README test-count claims disagree with actual npm test ($ACTUAL_TESTS):"
      echo "$WRONG_CLAIMS" | sed 's/^/    /'
    else
      pass "README test-count claims match actual ($ACTUAL_TESTS tests)"
    fi
  fi
else
  fail "node or package.json not found, so the tests did not run"
fi

# --- 5. Version consistency across files -------------------------------------

# Anchored version match (panel finding 2026-07-16): the previous bare
# `grep -q "$CANON_VERSION"` treated dots as regex wildcards and matched
# substrings, so 13.8.0, 3.8.0-rc1, and 3x8x0 all false-PASSED against 3.8.0.
# Dots are escaped and the version must not extend into a longer version-ish
# token on either side.
version_match() {
  local esc="${CANON_VERSION//./\\.}"
  grep -qE "(^|[^0-9.])${esc}([^0-9A-Za-z.-]|\$)"
}

check_version_in() {
  local file="$1"
  local pattern="$2"
  local label="$3"
  local found
  found=$(grep -E "$pattern" "$file" 2>/dev/null | head -1 || true)
  if [ -z "$found" ]; then
    fail "$label not found in $file"
    return
  fi
  if echo "$found" | version_match; then
    pass "$label matches canonical version $CANON_VERSION"
  else
    fail "$label does NOT match canonical version $CANON_VERSION:"
    echo "    $found"
  fi
}

check_version_in "package.json" '"version"' "package.json version"
check_version_in "skills/agent-review-panel/eval-suite.json" '"version"' "agent-review-panel eval-suite version"
check_version_in "skills/agent-review-panel/SKILL.md" '^# Agent Review Panel v' "SKILL.md h1 header"

# HTML footer (v2.16.4+ requires full semver match). The HTML agent reads prompt-templates.md, not
# SKILL.md, so both must carry the version.
check_version_in "skills/agent-review-panel/SKILL.md" 'HTML footer should read "Agent Review Panel v' "SKILL.md HTML footer instruction"
check_version_in "skills/agent-review-panel/references/prompt-templates.md" '^"Generated by Agent Review Panel v' "prompt-templates.md HTML footer"

# Marketplace entry version — match by the current plugin name (auto-detected above)
MP_ENTRY_VERSION=$(grep -A3 "\"name\": \"${PLUGIN_NAME}\"" .claude-plugin/marketplace.json | grep '"version"' | head -1 | sed -E 's/.*"([^"]+)".*/\1/' || true)
if [ "$MP_ENTRY_VERSION" != "$CANON_VERSION" ]; then
  fail "marketplace.json ${PLUGIN_NAME} entry version ($MP_ENTRY_VERSION) does NOT match canonical ($CANON_VERSION)"
else
  pass "marketplace.json ${PLUGIN_NAME} entry version matches canonical"
fi

# --- 6. ROADMAP has a row for the canonical version --------------------------

if grep -qE "^\| v${CANON_VERSION//./\\.}[[:space:]]*\|" ROADMAP.md; then
  pass "ROADMAP.md has a row for v$CANON_VERSION"
else
  fail "ROADMAP.md has NO row for v$CANON_VERSION — version table frozen"
fi

# --- 7. CHANGELOG has a section for the canonical version --------------------

if grep -qF "## [${CANON_VERSION}]" CHANGELOG.md; then
  pass "CHANGELOG.md has a section for [${CANON_VERSION}]"
else
  fail "CHANGELOG.md has NO section for [${CANON_VERSION}] — changelog frozen"
fi

# --- 8. VoltAgent catalog drift ----------------------------------------------
#
# Every `voltagent-<family>:<slug>` referenced in the live skill files must
# resolve to a real agent in the vendored snapshot (references/voltagent-catalog.json).
# Catches upstream renames/removals the docs still name. Snapshot is regenerated
# by scripts/refresh-voltagent-catalog.sh. (Also enforced by the node test suite.)

if CATALOG_OUTPUT=$(bash scripts/voltagent-catalog-check.sh --quiet 2>&1); then
  pass "VoltAgent catalog: no dangling agent references in live skill files"
else
  fail "VoltAgent catalog check did not pass:"
  echo "$CATALOG_OUTPUT" | sed 's/^/    /'
fi

# --- Summary -----------------------------------------------------------------

echo ""
if [ "$FAIL" -eq 0 ]; then
  echo "🎉 All release-check assertions passed."
  exit 0
else
  echo "💥 Release-check found drift. Fix the failures above before tagging a release."
  exit 1
fi
