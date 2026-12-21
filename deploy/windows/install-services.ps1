#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  用 NSSM 把网站和通知 worker 注册成两个 Windows 服务（开机自启、崩溃自动重启、日志轮转）。可重复运行：已存在的服务会被更新。

.DESCRIPTION
  网站：  node --env-file=<环境变量文件> <应用目录>\.next\standalone\server.js        （服务名 PandaTablyWeb）
  worker：node --env-file=<环境变量文件> --import tsx scripts\worker.mts                （服务名 PandaTablyWorker）

  密钥（DATABASE_URL、APP_URL、WHATSAPP_*）只放在应用目录之外的环境变量文件里，由 node 自己的 --env-file 读取：
  不写进仓库，也不写进 NSSM / 注册表。NSSM 里只放不涉密的 NODE_ENV、PORT、HOSTNAME。
  HOSTNAME 必须是 0.0.0.0：绑 127.0.0.1 时，经反向代理换了 Host 访问会重定向循环。
  所以 3000 端口会监听所有网卡，请务必让它不对外开放（见 README 的「防火墙」一节）。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\deploy\windows\install-services.ps1
  powershell -ExecutionPolicy Bypass -File .\deploy\windows\install-services.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    # 应用目录（含 package.json、.next 的那个）。默认取本脚本往上两层。
    [string]$AppDir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)),
    # 运行时数据根目录：config\（环境变量文件）、logs\、backups\。必须在应用目录之外。
    [string]$BaseDir = 'C:\panda-tably',
    # 环境变量文件。默认 <BaseDir>\config\.env.production
    [string]$EnvFile,
    # nssm.exe 的名字或完整路径
    [string]$Nssm = 'nssm',
    [int]$Port = 3000,
    [string]$ServicePrefix = 'PandaTably',
    # 注册后不启动服务
    [switch]$NoStart,
    # 停止并删除这两个服务
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$webName = "${ServicePrefix}Web"
$workerName = "${ServicePrefix}Worker"

function Resolve-Tool([string]$Name, [string]$Hint) {
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cmd) { throw "找不到 $Name。$Hint" }
    return $cmd.Source
}

# 把一个参数按 Windows 命令行规则加引号。PowerShell 5.1 和 7 往原生程序传带引号的参数时行为不一致，
# 所以这里自己拼好整条命令行，用 Process 启动 nssm，保证两个版本的结果一样。
function ConvertTo-CmdArg([string]$Value) {
    if ($Value -eq '') { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }
    $v = $Value -replace '(\\*)"', '$1$1\"'
    $v = $v -replace '(\\+)$', '$1$1'
    return '"' + $v + '"'
}

function Invoke-Nssm {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $script:nssmExe
    $psi.Arguments = (($args | ForEach-Object { ConvertTo-CmdArg ([string]$_) }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    # nssm 重定向时输出的是 UTF-16
    $psi.StandardOutputEncoding = [System.Text.Encoding]::Unicode
    $psi.StandardErrorEncoding = [System.Text.Encoding]::Unicode
    $proc = [System.Diagnostics.Process]::Start($psi)
    $out = $proc.StandardOutput.ReadToEnd() + $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    if ($proc.ExitCode -ne 0) { throw "nssm $($args[0]) $($args[1]) 失败（退出码 $($proc.ExitCode)）：$($out.Trim())" }
}

function Wait-ServiceGone([string]$Name) {
    for ($i = 0; $i -lt 30; $i++) {
        if (-not (Get-Service -Name $Name -ErrorAction SilentlyContinue)) { return }
        Start-Sleep -Seconds 1
    }
    throw "服务 $Name 没能删除（可能需要关闭服务管理器窗口后重试）"
}

$script:nssmExe = Resolve-Tool $Nssm 'NSSM 从 https://nssm.cc 下载，解压后把 win64 目录加入 PATH，或用 -Nssm 指定 nssm.exe 的完整路径。'

if ($Uninstall) {
    foreach ($name in @($workerName, $webName)) {
        if (Get-Service -Name $name -ErrorAction SilentlyContinue) {
            Write-Host "==> 删除服务 $name"
            Stop-Service -Name $name -Force -ErrorAction SilentlyContinue
            Invoke-Nssm remove $name confirm
            Wait-ServiceGone $name
        }
    }
    Write-Host '服务已删除（日志、环境变量文件、备份都还在 BaseDir 里，没有动）。'
    return
}

# ---------- 前置检查 ----------
if (-not $EnvFile) { $EnvFile = Join-Path (Join-Path $BaseDir 'config') '.env.production' }
$AppDir = (Resolve-Path -LiteralPath $AppDir).Path
$nodeExe = Resolve-Tool 'node' '请先安装 Node.js 24 LTS（https://nodejs.org），并重新打开 PowerShell。'
$nodeVersion = (& $nodeExe --version).Trim().TrimStart('v')
if ([int]($nodeVersion.Split('.')[0]) -lt 24) { Write-Warning "当前 Node.js 是 v${nodeVersion}，项目按 Node 24 开发和测试，建议升级。" }

$standalone = Join-Path (Join-Path $AppDir '.next') 'standalone'
$serverJs = Join-Path $standalone 'server.js'
if (-not (Test-Path -LiteralPath $serverJs)) { throw "没有找到 $serverJs。先运行 deploy\windows\update.ps1 完成安装依赖、迁移和构建。" }
if (-not (Test-Path -LiteralPath (Join-Path (Join-Path $AppDir 'node_modules') 'tsx'))) { throw 'node_modules 里没有 tsx（worker 要用）。先运行 deploy\windows\update.ps1。' }

if (-not (Test-Path -LiteralPath $EnvFile)) {
    throw "没有找到环境变量文件 $EnvFile。复制仓库里的 .env.example 过去，至少填 DATABASE_URL 和 APP_URL（https://你的域名），见 deploy\windows\README.md。"
}
$EnvFile = (Resolve-Path -LiteralPath $EnvFile).Path
$appPrefix = $AppDir.TrimEnd('\') + '\'
if ($EnvFile.StartsWith($appPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "环境变量文件不能放在应用目录里（$EnvFile）：构建和更新会碰这个目录，也容易被误提交或误拷贝。请放到 $BaseDir\config\ 下。"
}
foreach ($required in @('DATABASE_URL', 'APP_URL')) {
    if (-not (Select-String -LiteralPath $EnvFile -Pattern "^\s*$required\s*=\s*\S" -Quiet)) {
        throw "$EnvFile 里没有设置 ${required}。"
    }
}

# 只让 SYSTEM 和 Administrators 读环境变量文件（用 SID，不受系统语言影响）：去掉继承，其余用户都没有权限。
Write-Host "==> 收紧 $EnvFile 的访问权限（仅 SYSTEM 和 Administrators）"
& icacls.exe $EnvFile /inheritance:r /grant:r '*S-1-5-18:(F)' '*S-1-5-32-544:(F)' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls 失败（退出码 $LASTEXITCODE）" }

$logDir = Join-Path $BaseDir 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

# ---------- 注册服务 ----------
function Set-AppService {
    param(
        [string]$Name, [string]$Display, [string]$Description,
        [string]$Directory, [string]$Parameters, [string[]]$EnvPairs,
        [string]$LogPrefix, [int]$StopWaitMs
    )
    if (Get-Service -Name $Name -ErrorAction SilentlyContinue) {
        Write-Host "==> 更新服务 $Name"
        # 先停掉，免得 nssm set 改的是正在运行的服务
        Stop-Service -Name $Name -Force -ErrorAction SilentlyContinue
    } else {
        Write-Host "==> 注册服务 $Name"
        Invoke-Nssm install $Name $nodeExe
    }
    Invoke-Nssm set $Name Application $nodeExe
    Invoke-Nssm set $Name AppDirectory $Directory
    Invoke-Nssm set $Name AppParameters $Parameters
    Invoke-Nssm set $Name DisplayName $Display
    Invoke-Nssm set $Name Description $Description
    Invoke-Nssm set $Name Start SERVICE_AUTO_START
    Invoke-Nssm set $Name AppEnvironmentExtra @EnvPairs
    # 崩溃后 5 秒重启；启动不到 10 秒就退出算「抖动」，NSSM 会逐步拉长重启间隔，不会把机器打满。
    Invoke-Nssm set $Name AppExit Default Restart
    Invoke-Nssm set $Name AppRestartDelay 5000
    Invoke-Nssm set $Name AppThrottle 10000
    # 停服务时先发 Ctrl+C（node 收到 SIGINT，worker 会处理完当前一批再退出），等 StopWaitMs 毫秒，超时才强杀。
    Invoke-Nssm set $Name AppStopMethodConsole $StopWaitMs
    # 日志：追加写，按大小（10 MB）或每天轮转；运行中也能轮转。旧日志自动改名保留，注意定期清理 logs 目录。
    Invoke-Nssm set $Name AppStdout (Join-Path $logDir "$LogPrefix.out.log")
    Invoke-Nssm set $Name AppStderr (Join-Path $logDir "$LogPrefix.err.log")
    Invoke-Nssm set $Name AppStdoutCreationDisposition 4
    Invoke-Nssm set $Name AppStderrCreationDisposition 4
    Invoke-Nssm set $Name AppRotateFiles 1
    Invoke-Nssm set $Name AppRotateOnline 1
    Invoke-Nssm set $Name AppRotateSeconds 86400
    Invoke-Nssm set $Name AppRotateBytes 10485760
    # 本机装了 PostgreSQL 服务（EDB 安装包的默认名）就等它先起来；没有就不设依赖（数据库在别的机器上）。
    $pg = Get-Service -Name 'postgresql-x64-*' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($pg) { Invoke-Nssm set $Name DependOnService $pg.Name }
}

$envArg = "--env-file=`"$EnvFile`""
Set-AppService -Name $webName -Display 'Panda Tably 网站' -Description 'Panda Tably 订座与扫码点单（Next.js standalone）' `
    -Directory $standalone -Parameters "$envArg `"$serverJs`"" `
    -EnvPairs @('NODE_ENV=production', 'NEXT_TELEMETRY_DISABLED=1', "PORT=$Port", 'HOSTNAME=0.0.0.0') `
    -LogPrefix 'web' -StopWaitMs 10000

Set-AppService -Name $workerName -Display 'Panda Tably 通知 worker' -Description 'Panda Tably WhatsApp 通知投递（pnpm worker 的等价命令）' `
    -Directory $AppDir -Parameters "$envArg --import tsx scripts\worker.mts" `
    -EnvPairs @('NODE_ENV=production', 'NEXT_TELEMETRY_DISABLED=1') `
    -LogPrefix 'worker' -StopWaitMs 60000

if ($NoStart) {
    Write-Host "已注册，未启动（-NoStart）。启动：Start-Service $webName, $workerName"
    return
}

foreach ($name in @($webName, $workerName)) {
    Write-Host "==> 启动 $name"
    Start-Service -Name $name
}

Write-Host '==> 等网站就绪（/api/health）'
$healthUrl = "http://127.0.0.1:$Port/api/health"
$ok = $false
for ($i = 0; $i -lt 45 -and -not $ok; $i++) {
    try {
        $r = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 5
        $ok = ($r.StatusCode -eq 200)
    } catch {
        Start-Sleep -Seconds 2
    }
}
if (-not $ok) {
    throw "服务已注册，但 $healthUrl 90 秒内没有返回 200。看 $logDir\web.err.log 和 web.out.log（常见原因：环境变量文件填错、数据库连不上、端口被占用），见 README 的「故障排查」。"
}
Write-Host "服务运行正常：$healthUrl 返回 200。"
Write-Host "日志目录：$logDir"
Write-Host "提醒：网站监听 0.0.0.0:${Port}，请确认防火墙没有放行这个端口（README「防火墙」），对外只开 80/443（反向代理）。"
