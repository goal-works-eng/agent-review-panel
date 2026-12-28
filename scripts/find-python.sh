# Source this file. It sets PYTHON to a command that really runs Python 3, or returns 1.
# `command -v python3` is not enough: on Windows that name is often a Microsoft Store stub.
PYTHON=()
for _candidate in "python3" "python" "py -3"; do
  # shellcheck disable=SC2086  # "py -3" is a command and its argument
  if $_candidate -c 'import sys; sys.exit(sys.version_info[0] != 3)' >/dev/null 2>&1; then
    read -r -a PYTHON <<<"$_candidate"
    PYTHON+=(-X utf8)
    break
  fi
done
unset _candidate
if [ "${#PYTHON[@]}" -eq 0 ]; then
  echo "ERROR: Python 3 not found (tried python3, python, py -3)" >&2
  return 1
fi
