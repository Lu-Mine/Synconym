#!/usr/bin/env bash
# Deployment helper for lumineecs systemd + Nginx split layout.
# CI builds frontend-current/ and prunes production node_modules, rsyncs to
# /www/wwwroot/synconym/staging/, and triggers atomic release activation.
# Sourcing this file only defines functions without side effects.

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

valid_revision() { [[ $1 =~ ^[0-9a-f]{40}$ ]]; }

configure_deployment() {
  base=${SYNCONYM_APP_BASE:-/www/wwwroot/synconym}
  staging=$base/staging
  releases=$base/releases
  shared=$base/shared
  current=$base/current
  service=${SYNCONYM_SERVICE:-syn.service}
  port=${SYNCONYM_PORT:-3200}
  keep_releases=${SYNCONYM_KEEP_RELEASES:-5}
}

prepare_frontend_bundle() {
  local release=$1 target=$2 revision=$3 candidate
  valid_revision "$revision" || { echo 'Invalid revision' >&2; return 2; }
  candidate=$(mktemp -d "${TMPDIR:-/tmp}/synconym-front.XXXXXXXX") || return 1
  rmdir "$candidate"
  if ! python3 "$script_dir/prepare-frontend.py" "$release/public" "$candidate" "$revision"; then
    rm -rf "$candidate"
    return 1
  fi
  rm -rf "$target"
  if ! cp -a "$candidate" "$target"; then
    rm -rf "$candidate" "$target"
    return 1
  fi
  if ! mkdir -p "$target/assets" || ! cp -a "$candidate" "$target/assets/$revision"; then
    rm -rf "$candidate" "$target"
    return 1
  fi
  rm -rf "$candidate"
}

switch_current() {
  local target=$1 link=$2 next="$2.next"
  rm -f "$next" || return 1
  ln -s "$target" "$next" || return 1
  mv -Tf "$next" "$link"
}

link_shared() {
  local release=$1 shared_dir=$2
  if [[ -d "$shared_dir/public/textbooks" ]]; then
    mkdir -p "$release/public"
    ln -sfn "$shared_dir/public/textbooks" "$release/public/textbooks"
  fi
}

service_ctl() {
  local action=$1
  sudo systemctl "$action" "$service"
}

healthy() {
  local i
  for i in {1..15}; do
    if curl -fsS --max-time 2 "http://127.0.0.1:${port}/healthz" | node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{try{let h=JSON.parse(s);process.exit(h.status==="ok"&&h.db!==false?0:1)}catch{process.exit(1)}})'; then
      return 0
    fi
    sleep 2
  done
  return 1
}

prune_releases() {
  local releases_dir=$1 current_link=$2 keep=$3 active="" kept=0 dir
  if [[ -L $current_link ]]; then
    active=$(readlink -f "$current_link" || true)
  fi
  [[ -n $active ]] && kept=1
  local entries=()
  while IFS= read -r dir; do
    [[ -n $dir ]] && entries+=("${dir%/}")
  done < <(ls -1dt "$releases_dir"/*/ 2>/dev/null || true)
  for dir in "${entries[@]}"; do
    [[ -n $active && $dir == "$active" ]] && continue
    if (( kept < keep )); then
      kept=$((kept + 1))
    else
      rm -rf "$dir"
    fi
  done
}

rollback_release() {
  local previous=$1
  echo 'Deployment failed; restoring previous release' >&2
  [[ -n $previous && -d $previous ]] || return 1
  switch_current "$previous" "$current" || return 1
  service_ctl restart || return 1
  healthy
}

deploy_release() {
  local revision=$1 previous="" target
  valid_revision "$revision" || { echo 'Invalid revision' >&2; return 2; }
  configure_deployment
  [[ -d $staging ]] || { echo "Missing staging directory: $staging" >&2; return 1; }
  mkdir -p "$releases" "$shared"
  exec 9>"$base/deploy.lock"
  flock -w 600 9 || { echo 'Deployment is locked' >&2; return 1; }

  if [[ -L $current ]]; then
    previous=$(readlink -f "$current" || true)
  fi
  target="$releases/$revision"
  if [[ -n $previous && $target == "$previous" ]]; then
    target="$releases/${revision}-$(date +%Y%m%d%H%M%S)-$$"
  elif [[ -e $target || -L $target ]]; then
    rm -rf "$target"
  fi
  cp -al "$staging" "$target" || return 1
  printf '%s\n' "$revision" > "$target/.deployed-revision"
  link_shared "$target" "$shared"
  if [[ ! -d $target/frontend-current ]]; then
    prepare_frontend_bundle "$target" "$target/frontend-current" "$revision" || return 1
  fi

  switch_current "$target" "$current" || return 1
  if ! service_ctl restart || ! healthy; then
    if [[ -n $previous && $previous != "$target" ]]; then
      rollback_release "$previous" || echo 'Rollback failed' >&2
    fi
    rm -rf "$target"
    return 1
  fi
  prune_releases "$releases" "$current" "$keep_releases"
  echo "Deployed $revision"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  set -Eeuo pipefail
  if (( $# == 1 )) && valid_revision "$1"; then
    deploy_release "$1"
  else
    echo 'Usage: github-deploy.sh <40-hex-revision>' >&2
    exit 2
  fi
fi
