import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";

// 整条跑一遍 pnpm backup 的脚本，pg_dump 换成假的（不连任何库）。Windows 没有 umask / POSIX 权限位，跳过。
describe.skipIf(process.platform === "win32")("pnpm backup 写出来的文件", () => {
  const root = mkdtempSync(join(tmpdir(), "pt-backup-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("只有属主能读（里面有客人手机号和员工密码哈希），和 docker/backup.sh 一样", () => {
    const fake = join(root, "pg_dump");
    writeFileSync(fake, '#!/bin/sh\nfor last; do :; done\necho dump > "$last"\n');
    chmodSync(fake, 0o755);
    const dir = join(root, "backups");
    // 先放开 umask，免得测试机本来就收得紧、旧代码也能过
    execFileSync("sh", ["-c", 'umask 022; exec node --import tsx scripts/backup.mts --dir "$1"', "sh", dir], {
      env: { ...process.env, DATABASE_URL: "postgres://nobody@127.0.0.1:1/umask_check", PG_BIN_DIR: root },
      stdio: "pipe",
    });
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(statSync(join(dir, files[0]!)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
});
