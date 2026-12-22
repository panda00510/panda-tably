#!/bin/sh
# 生产库的备份和恢复，在 compose.prod.yaml 的 backup 服务里运行（postgres 镜像自带 pg_dump / pg_restore）。用法：
#   backup.sh daemon                  常驻：每天 BACKUP_HOUR_UTC 点后备一次；停机错过的、一份都没有的，启动时补上
#   backup.sh once                    现在备一份
#   backup.sh restore <文件名> [库名]  恢复到一个「新」库并核对行数；不动正式库
# 文件名和 pnpm backup 一样：<库名>_<UTC 时间>.dump（先写 .partial，成功才改名），只保留最近 BACKUP_KEEP 份。
set -eu
umask 077 # 备份里有客人手机号和员工密码哈希，只有属主能读
DIR=/backups
DB=$PGDATABASE
KEEP=${BACKUP_KEEP:-14}
HOUR=${BACKUP_HOUR_UTC:-19} # 19:00 UTC = 新加坡凌晨 3 点

case $KEEP in '' | *[!0-9]* | 0*) echo "BACKUP_KEEP 必须是 ≥1 的整数" >&2 && exit 2 ;; esac
case $HOUR in 0[0-9]) HOUR=${HOUR#0} ;; esac
case $HOUR in [0-9] | 1[0-9] | 2[0-3]) ;; *) echo "BACKUP_HOUR_UTC 必须是 0–23" >&2 && exit 2 ;; esac

# 本库的备份，新的在前
list() { ls "$DIR" | grep -E "^${DB}_[0-9]{8}T[0-9]{6}Z\.dump$" | sort -r || true; }

dump() {
  name=${DB}_$(date -u +%Y%m%dT%H%M%SZ).dump
  if [ -e "$DIR/$name" ]; then echo "[backup] 已有同名文件 $name，不覆盖" >&2 && return 1; fi
  if ! pg_dump -Fc --no-owner --no-acl -f "$DIR/$name.partial"; then
    rm -f "$DIR/$name.partial"
    echo "[backup] 备份失败" >&2
    return 1
  fi
  mv "$DIR/$name.partial" "$DIR/$name"
  echo "[backup] 备份完成 $name（$(du -h "$DIR/$name" | cut -f1)）"
  list | tail -n +$((KEEP + 1)) | while read -r old; do
    rm -f "$DIR/$old"
    echo "[backup] 清理旧备份 $old"
  done
}

# 每张业务表和迁移记录表的行数：「模式.表 行数」
counts() {
  psql -d "$1" -v ON_ERROR_STOP=1 -AtF ' ' -c "select schemaname || '.' || tablename, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I', schemaname, tablename), false, true, '')))[1]::text from pg_tables where schemaname in ('public', 'drizzle') order by 1"
}

case ${1:-} in
daemon)
  trap 'exit 0' TERM INT
  echo "[backup] 每天 ${HOUR}:00 UTC 之后备份到 $DIR，保留 $KEEP 份"
  while :; do
    # 首次部署时迁移还没跑完：别把空库当备份存下来。连不上库等其他错误照常走下面的 dump，由它报出来。
    case $(psql -Atc 'select count(*) from drizzle.__drizzle_migrations' 2>&1) in
    0 | *'does not exist'*)
      sleep 5 &
      wait $!
      continue
      ;;
    esac
    now=$(date -u +%s)
    # 最近一个应该备份的时刻；最新的备份比它早（或还没有备份）就备
    due=$((now - (now - HOUR * 3600) % 86400))
    point=${DB}_$(date -u -d "@$due" +%Y%m%dT%H%M%SZ).dump
    newest=$(list | head -n 1)
    if [ "$newest" \< "$point" ]; then dump || true; fi
    sleep 300 &
    wait $!
  done
  ;;
once) dump ;;
restore)
  file=${2:-}
  new=${3:-${DB}_restore_$(date -u +%Y%m%d%H%M%S)}
  if [ -z "$file" ] || [ ! -f "$DIR/$file" ]; then
    echo "用法：restore <文件名> [新库名]。现有备份（新的在前）：" >&2
    list >&2
    exit 2
  fi
  case $new in *[!a-z0-9_]* | "$DB") echo "新库名只能用小写字母、数字、下划线，且不能是正式库 $DB" >&2 && exit 2 ;; esac
  createdb "$new" # 库已存在会在这里失败，绝不覆盖
  if ! pg_restore --no-owner --no-acl --exit-on-error -d "$new" "$DIR/$file"; then
    dropdb "$new" # 只删刚刚自己建的半成品
    echo "恢复失败" >&2
    exit 1
  fi
  counts "$new" >/tmp/restored
  counts "$DB" >/tmp/current 2>/dev/null || : >/tmp/current # 正式库坏了 / 没了也照样能恢复
  echo "表 / 备份里的行数 / 正式库现在的行数"
  awk 'NR == FNR { now[$1] = $2; next } { printf "  %-40s %8s %8s\n", $1, $2, ($1 in now ? now[$1] : "-") }' /tmp/current /tmp/restored
  if ! grep -q '^drizzle.__drizzle_migrations [1-9]' /tmp/restored; then
    echo "恢复出来的库里没有迁移记录，这不是一份完整的备份" >&2
    exit 1
  fi
  echo "已恢复到新库 $new（正式库 $DB 没有改动）。备份之后的新数据会让两列不同，属正常。"
  ;;
*)
  echo "用法：backup.sh daemon | once | restore <文件名> [新库名]" >&2
  exit 2
  ;;
esac
