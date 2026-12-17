#!/bin/sh
# 仅由 deploy-n1.sh 在 N1 独立发布目录内调用。
set -eu
umask 077
rev=$1
idle_inode=$2
dir=$PWD
project=/overlay/ffp-game
tag=ffp-game:latest
switched=no
compose() { (cd "$project" && docker compose "$@"); }
recreate() { compose up -d --no-build --pull never --no-deps --force-recreate ffp-game; }
health() {
  for i in $(seq 1 60); do
    if [ "$(docker inspect -f '{{.State.Health.Status}}' ffp-game)" = healthy ] &&
       [ "$(curl -fsS --max-time 4 http://127.0.0.1:3000/api/health)" = '{"ok":true}' ]; then
      return 0
    fi
    sleep 3
  done
  return 1
}
finish() {
  code=$?
  trap - EXIT INT TERM
  if [ "$code" -eq 0 ]; then echo done > state; return; fi
  if [ "$switched" = yes ]; then
    echo '切换失败，恢复原镜像与原 Compose 配置，保留持久卷中的数据'
    if docker tag "$old" "$tag" && recreate && health &&
       [ "$(docker inspect -f '{{.Image}}' ffp-game)" = "$old" ]; then
      echo "回滚成功，原镜像 $old 已健康"
    else
      echo "紧急：自动回滚未通过，请检查 $dir 的备份和容器日志"
    fi
  else
    echo '预检或备份失败，未切换容器'
  fi
  echo failed > state
  exit "$code"
}
trap finish EXIT
trap 'exit 1' INT TERM
exec 9>/overlay/ffp-game-release.lock
flock -n 9 || { echo '已有部署正在进行'; exit 1; }
sha256sum -c dist.sha256 >/dev/null
(cd "$project" && sha256sum -c "$dir/compose.sha256")
[ "$(compose config --hash '*' | awk '$1=="ffp-game"{print $2}')" = "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' ffp-game)" ]
old=$(docker inspect -f '{{.Image}}' ffp-game)
[ "$old" = "$(docker image inspect -f '{{.Id}}' "$tag")" ]
[ "$(docker inspect -f '{{.State.Health.Status}}' ffp-game)" = healthy ]
volume=$(docker volume inspect -f '{{.Mountpoint}}' ffp-game_ffp-data)
[ "$volume" = "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}' ffp-game)" ]
[ -s "$volume/ffp.db" ]
docker exec -i ffp-game sha256sum -c - < packages.sha256
docker exec -i ffp-game node <<'JS'
const installed = require('./node_modules/.package-lock.json').packages;
const locked = require('./package-lock.json').packages;
for (const [path, pkg] of Object.entries(locked)) {
  if (path && !pkg.dev && !pkg.optional && !installed[path]) throw Error('缺少 ' + path);
}
for (const [path, pkg] of Object.entries(installed)) {
  if (pkg.version !== locked[path]?.version || require('./' + path + '/package.json').version !== pkg.version)
    throw Error('版本不符 ' + path);
}
console.log('[4/7] Compose、持久卷、依赖清单及 ' + Object.keys(installed).length + ' 个已安装依赖通过');
JS
config() {
  # Compose 的环境变量来自映射，创建容器时次序不固定。命令和健康检查的参数顺序仍须严格一致。
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' ffp-game > environment
  LC_ALL=C sort environment
  docker inspect -f '{{.Config.User}} {{json .Config.Cmd}} {{json .Config.Healthcheck}} {{.HostConfig.NetworkMode}} {{json .HostConfig.RestartPolicy}} {{json .Mounts}}' ffp-game
}
database() {
  docker exec -i ffp-game node <<'JS'
const db = require('better-sqlite3')(process.env.DB_PATH, { readonly: true, fileMustExist: true });
if (db.pragma('quick_check', {simple:true}) !== 'ok' || db.pragma('foreign_key_check').length) throw Error('数据库检查失败');
for (const [table, order] of [['players','token'], ['matches','id'], ['match_members','token, match_id']]) {
  const hash = require('node:crypto').createHash('sha256');
  let count = 0;
  for (const row of db.prepare('SELECT * FROM ' + table + ' ORDER BY ' + order).iterate()) {
    hash.update(JSON.stringify(row));
    count++;
  }
  console.log(table, count, hash.digest('hex'));
}
db.close();
JS
}
check_files() {
  docker exec ffp-game sh -c 'find dist -type f | LC_ALL=C sort | xargs sha256sum' > current.sha256
  cmp dist.sha256 current.sha256
}
idle() {
  # 等待公网预检产生的短暂 HTTP keep-alive 释放，再判断是否有长连接。
  for i in $(seq 1 7); do
    active=$(awk -v allowed="$idle_inode" '$2 ~ /:0BB8$/ && $4=="01" && (!allowed || $10!=allowed) {
      print $10
    }' /proc/net/tcp*)
    if [ -z "$active" ]; then return 0; fi
    sleep 2
  done
  echo "尚有活动连接 $active，停止发布"
  return 1
}
idle
docker inspect ffp-game > previous-container.json
config > config.before
previous=$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' ffp-game)
backup=ffp-game:rollback-$(echo "$old" | cut -c8-19)
docker tag "$old" "$backup"
docker image save -o previous-image.tar "$backup"
sha256sum previous-image.tar > image.sha256
if [ "$previous" = "$rev" ]; then
  check_files
  next=$old
  echo "同版重部署：全部构建产物一致，复用镜像 $old"
else
  # 原有 ARM64 依赖、用户、环境和健康检查原样继承。先移除旧资源，防止旧分片残留。
  printf 'FROM %s\nUSER root\nRUN rm -rf /app/dist\nCOPY dist /app/dist\nUSER node\nLABEL org.opencontainers.image.revision="%s" org.opencontainers.image.created="%s"\n' \
    "$backup" "$rev" "$(date -u +%FT%TZ)" > Dockerfile
  next=ffp-game:$rev
  tar -cf - Dockerfile dist | docker build --network none -t "$next" -
  docker run --rm -i --network none "$next" sha256sum -c - < dist.sha256 >/dev/null
fi
idle
database > data.before
[ "$(docker inspect -f '{{.Image}}' ffp-game)" = "$old" ]
idle
switched=yes
compose stop -t 30 ffp-game
[ "$(docker inspect -f '{{.State.ExitCode}}' ffp-game)" = 0 ]
cp -a "$volume" previous-data
(cd "$volume" && sha256sum ffp.db*) > data.sha256
(cd previous-data && sha256sum -c ../data.sha256)
echo '[5/7] 原镜像与停机数据库备份完成'
docker tag "$next" "$tag"
recreate
health
[ "$(docker inspect -f '{{.Image}}' ffp-game)" = "$(docker image inspect -f '{{.Id}}' "$next")" ]
[ "$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' ffp-game)" = "$rev" ]
config > config.after
cmp config.before config.after
check_files
database > data.after
cmp data.before data.after
echo '[6/7] 新容器健康，版本、配置、产物、玩家、战绩和成员关系校验通过'
echo verify > state
for i in $(seq 1 60); do
  if [ -f public.ok ]; then exit 0; fi
  if [ -f public.failed ]; then exit 1; fi
  sleep 2
done
echo '公网检查未确认，超时回滚'
exit 1
