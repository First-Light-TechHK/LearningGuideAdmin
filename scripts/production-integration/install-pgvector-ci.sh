#!/usr/bin/env bash
# Disposable Ubuntu GitHub runner only. No installation on developer machines.
set -euo pipefail
# Resolve the versioned server from its installed package. Check every tool's
# actual owner independently, including pg_config (package splits vary).
package_owner() {
  local entry
  entry=$(dpkg-query -S "$1") || return 1
  [[ "$entry" != *$'\n'* && "${entry#*: }" == "$1" ]] || return 1
  printf '%s\n' "${entry%%:*}"
}

# Require an installed package from this same PostgreSQL release. Ubuntu
# 24.04 ships pg_config and both PGXS makefiles in postgresql-client-16.
same_pg_release() {
  local status
  status=$(dpkg-query -W -f='${db:Status-Status} ${Version}' "$1") || return 1
  [[ "$status" == "installed $pg_release-"* || "$status" == "installed $pg_release" ]] || exit 1
}

discover_pg16() {
  local listing server file owner tool version release
  listing=$(dpkg-query -L postgresql-16) || return 1
  server=$(printf '%s\n' "$listing" | awk '/\/bin\/postgres$/ {n++; f=$0} END {if(n!=1) exit 1; print f}') || return 1
  pg_bin=${server%/postgres}
  [[ "$pg_bin" == /* && "$pg_bin" != *$'\r'* && "$(cd -P -- "$pg_bin" && pwd -P)" == "$pg_bin" ]] || return 1
  for tool in postgres initdb psql pg_config; do
    file="$pg_bin/$tool"
    [[ -f "$file" && -x "$file" && ! -L "$file" ]] || return 1
    owner=$(package_owner "$file") || return 1
    case "$tool:$owner" in
      postgres:postgresql-16|initdb:postgresql-16|psql:postgresql-client-16) ;;
      pg_config:postgresql-16|pg_config:postgresql-client-16|pg_config:postgresql-server-dev-16|pg_config:libpq-dev) ;;
      *) return 1 ;;
    esac
    version=$("$file" --version) || return 1
    if [[ "$tool" == pg_config ]]; then
      [[ "$version" == "PostgreSQL 16."* ]] || return 1
    else
      [[ "$version" == "$tool (PostgreSQL) 16."* ]] || return 1
    fi
    release=${version#*16.}
    release="16.${release%% *}"
    [[ "$release" =~ ^16\.[0-9]+$ ]] || return 1
    if [[ "$tool" == postgres ]]; then pg_release=$release; fi
    [[ "$release" == "$pg_release" ]] && same_pg_release "$owner" || return 1
    printf 'Verified %s (%s): %s\n' "$tool" "$owner" "$version"
  done
  pg_config="$pg_bin/pg_config"
  [[ "$("$pg_config" --bindir)" == "$pg_bin" ]] || return 1
}

pgxs_setting() {
  awk -v name="$1" '$1 == name && $2 == "=" {
    sub(/^[[:space:]]*[^[:space:]]+[[:space:]]*=[[:space:]]*/, "")
    sub(/[[:space:]]+$/, "")
    value = $0; count++
  } END { if (count != 1 || !length(value)) exit 1; print value }' "$pg_makefile"
}

# Keep the build directory and its cleanup trap local to this installation.
install_pgvector() (
  if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_OS:-}" != Linux ]]; then
    echo 'Only run this installer on a disposable Linux GitHub Actions runner' >&2
    exit 1
  fi
  : "${RUNNER_TEMP:?Missing GitHub runner temp}" "${GITHUB_OUTPUT:?Missing step output}"
  [[ "$RUNNER_TEMP" == /* && -d "$RUNNER_TEMP" && -w "$RUNNER_TEMP" ]] || exit 1
  [[ "$GITHUB_OUTPUT" == /* && -f "$GITHUB_OUTPUT" && ! -L "$GITHUB_OUTPUT" ]] || exit 1
  sudo apt-get update
  sudo apt-get install -y postgresql-16 postgresql-client-16 postgresql-server-dev-16 build-essential
  discover_pg16 || { echo 'Could not verify the installed PostgreSQL 16 tools' >&2; exit 1; }
  # Resolve both PGXS files from this exact installation, not a PATH wrapper.
  pkglib=$("$pg_config" --pkglibdir)
  [[ "$pkglib" == /* && "$pkglib" == "$(cd -P -- "$pg_bin/../lib" && pwd -P)" ]] || exit 1
  pgxs=$("$pg_config" --pgxs)
  [[ "$pgxs" == "$pkglib/pgxs/src/makefiles/pgxs.mk" ]] || exit 1
  pg_makefile="$pkglib/pgxs/src/Makefile.global"
  for file in "$pgxs" "$pg_makefile"; do
    [[ -f "$file" && ! -L "$file" && "$(cd -P -- "${file%/*}" && pwd -P)" == "${file%/*}" ]] || exit 1
    owner=$(package_owner "$file")
    [[ "$owner" == postgresql-client-16 || "$owner" == postgresql-server-dev-16 ]] || exit 1
    same_pg_release "$owner" || exit 1
  done
  # PGXS compiles bitcode with its configured clang and links it with llvm-lto.
  clang=$(pgxs_setting CLANG)
  llvm_bin=$(pgxs_setting LLVM_BINPATH)
  [[ "$clang" == /* && "$llvm_bin" == /* && "${clang##*/}" =~ ^clang-([0-9]+)$ ]] || exit 1
  major=${BASH_REMATCH[1]}
  sudo apt-get install -y "clang-$major" "llvm-$major"
  [[ -x "$clang" && "$(package_owner "$clang")" == "clang-$major" ]] || exit 1
  [[ -x "$llvm_bin/llvm-lto" && "$(package_owner "$llvm_bin/llvm-lto")" == "llvm-$major" ]] || exit 1
  "$clang" --version
  "$llvm_bin/llvm-lto" --version
  work=$(mktemp -d "${RUNNER_TEMP%/}/lg-vector.XXXXXXXX")
  trap 'rm -rf -- "$work"' EXIT
  cd "$work"
  curl --fail --silent --show-error --location --retry 3 \
    https://codeload.github.com/pgvector/pgvector/tar.gz/refs/tags/v0.8.7 -o source.tar.gz
  echo 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85  source.tar.gz' | sha256sum -c -
  tar xzf source.tar.gz
  make -C pgvector-0.8.7 PG_CONFIG="$pg_config" OPTFLAGS=""
  sudo make -C pgvector-0.8.7 PG_CONFIG="$pg_config" OPTFLAGS="" install
  printf 'pg_bin=%s\n' "$pg_bin" >> "$GITHUB_OUTPUT"
)

# Sourcing defines the same entry point for offline tests; never install on import.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  PATH=$(command -p getconf PATH)
  export PATH
  install_pgvector
fi
