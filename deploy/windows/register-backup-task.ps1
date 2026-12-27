#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  在任务计划程序里注册「每天备份数据库」任务：用 SYSTEM 账号，每天定点运行 scripts\backup.mts（pg_dump -Fc，保留最近 N 份）。

.DESCRIPTION
  连接串从环境变量文件读（node --env-file），所以任务命令行里没有任何密码。
  pg_dump 不在 PATH 里时，在环境变量文件里设置 PG_BIN_DIR（见 .env.example）。
  备份在任务计划程序里的结果：Get-ScheduledTaskInfo -TaskName PandaTablyBackup 看 LastTaskResult，0 = 成功。
  任务只写本机备份目录；拷到另一台机器 / 云盘由你自己决定怎么做（README「备份与恢复演练」）。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\deploy\windows\register-backup-task.ps1 -At 03:30 -Keep 21
  powershell -ExecutionPolicy Bypass -File .\deploy\windows\register-backup-task.ps1 -Unregister
#>
[CmdletBinding()]
param(
    [string]$AppDir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)),
    [string]$BaseDir = 'C:\panda-tably',
    [string]$EnvFile,
    [string]$BackupDir,
    # 每天几点（24 小时制，本机时间）。选打烊后、客流最少的时段。
    [string]$At = '03:00',
    [ValidateRange(1, 3650)][int]$Keep = 14,
    [string]$TaskName = 'PandaTablyBackup',
    [switch]$Unregister
)

$ErrorActionPreference = 'Stop'

if ($Unregister) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "已删除任务 $TaskName（已有的备份文件没有动）。"
    return
}

$AppDir = (Resolve-Path -LiteralPath $AppDir).Path
if (-not $EnvFile) { $EnvFile = Join-Path (Join-Path $BaseDir 'config') '.env.production' }
if (-not $BackupDir) { $BackupDir = Join-Path $BaseDir 'backups' }
if (-not (Test-Path -LiteralPath $EnvFile)) { throw "没有找到环境变量文件 $EnvFile" }
$EnvFile = (Resolve-Path -LiteralPath $EnvFile).Path
$nodeExe = (Get-Command node -ErrorAction Stop).Source
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

# 备份里有客人手机号和员工密码哈希。默认备份目录只留 SYSTEM 和 Administrators（和 install-services.ps1 对环境变量文件一样），
# 里面已有的备份跟着继承。自己指定的目录可能还有别的用途，不替你改权限，只提醒。
if ($BackupDir -eq (Join-Path $BaseDir 'backups')) {
    & icacls.exe $BackupDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls 失败（退出码 $LASTEXITCODE）" }
} else {
    Write-Warning "备份目录 $BackupDir 的权限没有改动。里面有客人手机号和员工密码哈希，请自己确认只有该看的账号能读。"
}

# 任务计划程序会把 Argument 原样当命令行用，所以路径自己加引号。
$arguments = "--env-file=`"$EnvFile`" --import tsx scripts\backup.mts --dir `"$BackupDir`" --keep $Keep"
$action = New-ScheduledTaskAction -Execute $nodeExe -Argument $arguments -WorkingDirectory $AppDir
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
# 错过了点（关机 / 睡眠）开机后补跑；最多跑 1 小时；上一次还没结束就不再叠加。
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'Panda Tably 数据库每日备份（pg_dump -Fc，保留最近 N 份）' -Force | Out-Null
Write-Host "已注册任务 $TaskName：每天 $At，保留 $Keep 份，目录 $BackupDir"
Write-Host "现在手动跑一次验证：Start-ScheduledTask -TaskName $TaskName ; 几十秒后 Get-ScheduledTaskInfo -TaskName $TaskName | Select LastRunTime, LastTaskResult"
