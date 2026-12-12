#!/usr/bin/env bash
# Disposable Ubuntu GitHub runner only. No installation on developer machines.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux ]]
sudo apt-get update
sudo apt-get install -y postgresql-16 postgresql-client-16 postgresql-server-dev-16 build-essential
pg_config=/usr/lib/postgresql/16/bin/pg_config
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
curl --fail --silent --show-error --location --retry 3 \
  https://codeload.github.com/pgvector/pgvector/tar.gz/refs/tags/v0.8.7 -o source.tar.gz
echo 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85  source.tar.gz' | sha256sum -c -
tar xzf source.tar.gz
make -C pgvector-0.8.7 PG_CONFIG="$pg_config" OPTFLAGS=""
sudo make -C pgvector-0.8.7 PG_CONFIG="$pg_config" OPTFLAGS="" install
