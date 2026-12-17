#!/bin/bash
# 在 Mac 上运行。只打包已确认且与远端一致的 main，不取工作区的应用文件。
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# -lt 2 || $# -gt 3 || ! $1 =~ ^[0-9a-f]{7,40}$ || ! $2 =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ || ! ${3:-0} =~ ^[0-9]+$ ]]; then
  echo "用法: $0 <main 提交号> <公网 HTTPS 首页> [已确认闲置的单条连接 inode]" >&2
  exit 2
fi
rev=$(git rev-parse --verify "$1^{commit}")
public=${2%/}
check_main() {
  [[ $rev == "$(git rev-parse refs/heads/main)" &&
     $rev == "$(git ls-remote --exit-code origin refs/heads/main | cut -f1)" ]] || {
    echo "停止：指定提交与本地或远端 main 不一致" >&2
    exit 1
  }
}
check_main
echo "[1/7] 已锁定 main $rev"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export COPYFILE_DISABLE=1 LC_ALL=C
git archive "$rev" | tar -x -C "$work"
(
  cd "$work"
  # 仅编译，无需在 Mac 编译 SQLite 原生模块。运行时沿用 N1 已校验的 ARM64 依赖。
  unset NODE_ENV
  npm ci --ignore-scripts --include=dev --prefer-offline --no-audit --no-fund
  npm run build
  find dist -type f | sort | xargs shasum -a 256 > dist.sha256
  shasum -a 256 package.json package-lock.json > packages.sha256
  shasum -a 256 docker-compose.yml > compose.sha256
)
echo "[2/7] 生产构建通过，已生成 $(wc -l < "$work/dist.sha256" | tr -d ' ') 项校验值"
remote() { ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 n1 "$@"; }
get() { curl --compressed -fsS --connect-timeout 6 --max-time 22 "$public/$1"; }
[[ $(get api/health) == '{"ok":true}' ]] || { echo '公网预检失败'; exit 1; }
check_main
release=$(remote "umask 077; mktemp -d /overlay/ffp-release-${rev:0:7}.XXXXXX")
[[ "$release" =~ ^/overlay/ffp-release-[a-f0-9]+\.[a-zA-Z0-9]+$ ]] || exit 1
echo "[3/7] 公网预检通过，上传到 n1:$release"
tar --no-xattrs -cf - -C "$PWD/scripts" deploy-n1-remote.sh -C "$work" dist dist.sha256 packages.sha256 compose.sha256 |
  remote "cd $release && tar -xf -"
# 切换在 N1 独立运行。Mac 断线或公网检查没有确认时，由 N1 恢复旧镜像。
remote "cd $release && { nohup sh deploy-n1-remote.sh $rev ${3:-0} > deploy.log 2>&1 </dev/null & }"
verify_public() {
  [[ $(get api/health) == '{"ok":true}' ]] || return 1
  get '' | cmp - "$work/dist/client/index.html" || return 1
  local asset
  for asset in "$work"/dist/client/assets/index-*.{js,css}; do
    get "assets/$(basename "$asset")" | cmp - "$asset" || return 1
  done
}
lines=0
checked=no
while :; do
  state=$(remote "cd $release && { cat state 2>/dev/null || echo running; }")
  remote "cd $release && sed -n '$((lines + 1)),\$p' deploy.log" > "$work/log"
  cat "$work/log"
  lines=$((lines + $(wc -l < "$work/log")))
  case "$state" in
    verify)
      if [[ $checked == no ]]; then
        checked=yes
        if verify_public; then
          echo '[7/7] 公网健康、首页、JS、CSS 逐项校验通过'
          remote "touch $release/public.ok"
        else
          echo '公网验证失败，等待 N1 回滚' >&2
          remote "touch $release/public.failed"
        fi
      fi ;;
    done) echo "部署成功，main $rev，备份保留在 n1:$release"; exit 0 ;;
    failed) echo "部署失败，详见 n1:$release/deploy.log" >&2; exit 1 ;;
  esac
  sleep 3
done
