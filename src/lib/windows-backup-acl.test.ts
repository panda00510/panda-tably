import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

// Windows 上没有 umask，备份目录的权限只能靠脚本里的 icacls。这台机器跑不了 PowerShell，这里只核对脚本文字没被删改，
// 不等于在 Windows 上验证过。
test("注册备份任务时，默认备份目录只留 SYSTEM 和 Administrators（里面有客人手机号和员工密码哈希）", () => {
  const script = readFileSync("deploy/windows/register-backup-task.ps1", "utf8");
  expect(script).toContain("icacls.exe $BackupDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'");
  expect(script).toContain("if ($BackupDir -eq (Join-Path $BaseDir 'backups'))");
});
