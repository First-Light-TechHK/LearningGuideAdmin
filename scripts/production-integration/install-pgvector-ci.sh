#!/usr/bin/env bash
# Disposable Ubuntu GitHub runner only. No installation on developer machines.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_OS:-}" != Linux ]]; then
  echo 'Only run this installer on a disposable Linux GitHub Actions runner' >&2
  exit 1
fi
sudo apt-get update
sudo apt-get install -y postgresql-16 postgresql-client-16 postgresql-server-dev-16 build-essential
pg_config=/usr/lib/postgresql/16/bin/pg_config
# PGXS compiles bitcode with its configured clang and links it with llvm-lto.
# The default Ubuntu toolchain can have a different major version.
pgxs=$("$pg_config" --pgxs)
pg_makefile="$(dirname "$pgxs")/../Makefile.global"
clang=$(awk '$1 == "CLANG" && $2 == "=" { print $3 }' "$pg_makefile")
llvm_bin=$(awk '$1 == "LLVM_BINPATH" && $2 == "=" { print $3 }' "$pg_makefile")
if [[ ! "$clang" =~ ^/usr/bin/clang-([0-9]+)$ || -z "$llvm_bin" ]]; then
  echo 'Expected a versioned clang and LLVM_BINPATH in PostgreSQL 16 PGXS' >&2
  exit 1
fi
major=${BASH_REMATCH[1]}
sudo apt-get install -y "clang-$major" "llvm-$major"
"$clang" --version
"$llvm_bin/llvm-lto" --version
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
curl --fail --silent --show-error --location --retry 3 \
  https://codeload.github.com/pgvector/pgvector/tar.gz/refs/tags/v0.8.7 -o source.tar.gz
echo 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85  source.tar.gz' | sha256sum -c -
tar xzf source.tar.gz
make -C pgvector-0.8.7 PG_CONFIG="$pg_config" OPTFLAGS=""
sudo make -C pgvector-0.8.7 PG_CONFIG="$pg_config" OPTFLAGS="" install
