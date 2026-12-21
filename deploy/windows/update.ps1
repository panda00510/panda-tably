#Requires -Version 5.1
<#
.SYNOPSIS
  部署 / 更新：停服务 -> 安装依赖 -> 备份数据库 -> 迁移 -> 构建 -> 拷静态文件 -> 删 standalone 里的 .env -> 起服务 -> 健康检查。
  首次部署也先跑它（此时服务还没注册，会跳过停 / 起服务和健康检查），然后再跑 install-services.ps1。

.DESCRIPTION
  任何一步失败都会立刻停下并以非零退出码结束；健康检查没拿到 200 同样算失败。
  构建用的是一个占位 DATABASE_URL（和 Dockerfile 一样：构建期不连库），所以构建过程接触不到生产密钥；
  迁移和备份才用环境变量文件里的真实连接串（由 node --env-file 读取，不会进入本脚本的环境变量）。

  Windows 上 pnpm 的目录结构 + Next standalone 会创建符号链接。没有权限时 next build 会报 EPERM（symlink）：
  到「设置 -> 系统 -> 开发者选项」打开「开发人员模式」，或者用「以管理员身份运行」的 PowerShell 执行本脚本，然后重跑。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\deploy\windows\update.ps1
  powershell -ExecutionPolicy Bypass -File .\deploy\windows\update.ps1 -SkipBackup
#>
[CmdletBinding()]
param(
    [string]$AppDir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)),
    [string]$BaseDir = 'C:\panda-tably',
    # 环境变量文件，默认 <BaseDir>\config\.env.production（迁移和备份要用它里面的 DATABASE_URL）
    [string]$EnvFile,
    # 备份目录，默认 <BaseDir>\backups
    [string]$BackupDir,
    [string]$ServicePrefix = 'PandaTably',
    [int]$Port = 3000,
    # 等健康检查的最长秒数
    [int]$HealthTimeoutSec = 120,
    # 跳过更新前的数据库备份（不建议；迁移出问题时靠它回退）
    [switch]$SkipBackup
)

$ErrorActionPreference = 'Stop'
$webName = "${ServicePrefix}Web"
$workerName = "${ServicePrefix}Worker"
$step = 0

function Write-Step([string]$Text) {
    $script:step++
    Write-Host ''
    Write-Host "[$script:step] $Text" -ForegroundColor Cyan
}

# 跑一条原生命令，退出码非 0 就抛错（PowerShell 默认不会因为原生命令失败而停）。
function Invoke-Native([string]$What, [scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$What 失败（退出码 ${LASTEXITCODE}）" }
}

function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-HealthOnce([string]$Url) {
    try {
        $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5
        return ($r.StatusCode -eq 200)
    } catch {
        return $false
    }
}

try {
    $AppDir = (Resolve-Path -LiteralPath $AppDir).Path
    if (-not $EnvFile) { $EnvFile = Join-Path (Join-Path $BaseDir 'config') '.env.production' }
    if (-not $BackupDir) { $BackupDir = Join-Path $BaseDir 'backups' }
    $standalone = Join-Path (Join-Path $AppDir '.next') 'standalone'
    $logDir = Join-Path $BaseDir 'logs'

    $nodeExe = (Get-Command node -ErrorAction Stop).Source
    $pnpm = (Get-Command pnpm.cmd -ErrorAction Stop).Source
    $nodeVersion = (& $nodeExe --version).Trim().TrimStart('v')
    if ([int]($nodeVersion.Split('.')[0]) -lt 24) { Write-Warning "当前 Node.js 是 v${nodeVersion}，项目按 Node 24 开发和测试，建议升级。" }
    if (-not (Test-Path -LiteralPath $EnvFile)) {
        throw "没有找到环境变量文件 $EnvFile（迁移和备份要读 DATABASE_URL）。复制 .env.example 过去填好，见 deploy\windows\README.md。"
    }
    $EnvFile = (Resolve-Path -LiteralPath $EnvFile).Path

    $webService = Get-Service -Name $webName -ErrorAction SilentlyContinue
    $workerService = Get-Service -Name $workerName -ErrorAction SilentlyContinue
    $hasServices = ($null -ne $webService) -or ($null -ne $workerService)
    if ($hasServices -and -not (Test-Admin)) { throw '要停止 / 启动服务，需要「以管理员身份运行」的 PowerShell。' }

    Push-Location $AppDir
    try {
        # ---- 1. 停服务 ----
        Write-Step '停止服务'
        if ($hasServices) {
            # 构建会覆盖 .next，Windows 上正在运行的 node 会锁住文件，所以先停。更新期间网站不可用，通常几分钟。
            foreach ($svc in @($webService, $workerService)) {
                if ($svc) { Stop-Service -Name $svc.Name -Force }
            }
        } else {
            Write-Host "没有找到服务 $webName / $workerName，跳过（首次部署：完成后运行 install-services.ps1）。"
        }

        # ---- 2. 依赖 ----
        Write-Step '安装依赖（pnpm install --frozen-lockfile）'
        # 机器上如果设了 NODE_ENV=production，pnpm 会跳过 devDependencies，而 tsx、drizzle-kit 都在里面，所以安装时清掉它。
        $savedNodeEnv = $env:NODE_ENV
        Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
        try {
            Invoke-Native 'pnpm install' { & $pnpm install --frozen-lockfile }
        } finally {
            if ($null -ne $savedNodeEnv) { $env:NODE_ENV = $savedNodeEnv }
        }

        # ---- 3. 备份 ----
        Write-Step '更新前备份数据库（服务已停，没有写入；备份脚本要用 node_modules，所以排在安装依赖之后、迁移之前）'
        if ($SkipBackup) {
            Write-Host '已跳过（-SkipBackup）。' -ForegroundColor Yellow
        } else {
            Invoke-Native '数据库备份' { & $nodeExe "--env-file=$EnvFile" --import tsx scripts\backup.mts --dir $BackupDir }
        }

        # ---- 4. 迁移 ----
        Write-Step '数据库迁移（drizzle-kit migrate）'
        $drizzleKit = Join-Path (Join-Path (Join-Path $AppDir 'node_modules') 'drizzle-kit') 'bin.cjs'
        Invoke-Native '数据库迁移' { & $nodeExe "--env-file=$EnvFile" $drizzleKit migrate }

        # ---- 5. 构建 ----
        Write-Step '构建（pnpm build）'
        $savedDbUrl = $env:DATABASE_URL
        $env:DATABASE_URL = 'postgres://build:build@localhost:5432/build'
        $env:NEXT_TELEMETRY_DISABLED = '1'
        try {
            & $pnpm build
            if ($LASTEXITCODE -ne 0) {
                Write-Host ''
                Write-Host '构建失败。如果上面的错误里有 EPERM ... symlink：Windows 默认不允许普通用户创建符号链接。' -ForegroundColor Yellow
                Write-Host '解决：设置 -> 系统 -> 开发者选项 -> 打开「开发人员模式」（或改用管理员 PowerShell），然后重新运行本脚本。' -ForegroundColor Yellow
                throw "pnpm build 失败（退出码 ${LASTEXITCODE}）"
            }
        } finally {
            if ($null -ne $savedDbUrl) { $env:DATABASE_URL = $savedDbUrl } else { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
        }
        if (-not (Test-Path -LiteralPath (Join-Path $standalone 'server.js'))) { throw "构建完成但没有 $standalone\server.js（next.config.ts 需要 output: standalone）" }

        # ---- 6. 拷静态文件 ----
        Write-Step '拷贝 public\ 和 .next\static\ 到 .next\standalone\（standalone 服务器自己不带它们）'
        $publicSrc = Join-Path $AppDir 'public'
        $publicDst = Join-Path $standalone 'public'
        $staticSrc = Join-Path (Join-Path $AppDir '.next') 'static'
        $staticDst = Join-Path (Join-Path $standalone '.next') 'static'
        foreach ($dst in @($publicDst, $staticDst)) {
            if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
        }
        if (Test-Path -LiteralPath $publicSrc) { Copy-Item -LiteralPath $publicSrc -Destination $publicDst -Recurse -Force }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $staticDst) | Out-Null
        Copy-Item -LiteralPath $staticSrc -Destination $staticDst -Recurse -Force

        # ---- 7. 删 .env ----
        Write-Step '删除 .next\standalone 里被构建拷进去的 .env*（里面可能有密钥）'
        Get-ChildItem -LiteralPath $standalone -Force -Filter '.env*' | Remove-Item -Force
        if (@(Get-ChildItem -LiteralPath $standalone -Force -Filter '.env*').Count -ne 0) { throw ".next\standalone 里仍有 .env* 文件，中止（不让密钥留在构建产物里）" }

        # ---- 8. 起服务 ----
        Write-Step '启动服务'
        if ($hasServices) {
            foreach ($svc in @($webService, $workerService)) {
                if ($svc) { Start-Service -Name $svc.Name }
            }
        } else {
            Write-Host '没有已注册的服务，跳过。'
        }

        # ---- 9. 健康检查 ----
        Write-Step '健康检查'
        if ($webService) {
            $healthUrl = "http://127.0.0.1:$Port/api/health"
            $deadline = (Get-Date).AddSeconds($HealthTimeoutSec)
            $healthy = $false
            while ((Get-Date) -lt $deadline) {
                if (Test-HealthOnce $healthUrl) { $healthy = $true; break }
                Start-Sleep -Seconds 2
            }
            if (-not $healthy) {
                $errLog = Join-Path $logDir 'web.err.log'
                if (Test-Path -LiteralPath $errLog) {
                    Write-Host "---- $errLog 最后 30 行 ----" -ForegroundColor Yellow
                    Get-Content -LiteralPath $errLog -Tail 30
                }
                throw "$healthUrl 在 $HealthTimeoutSec 秒内没有返回 200。服务没有正常工作，回退办法见 deploy\windows\README.md「回滚」。"
            }
            Write-Host "$healthUrl -> 200"

            # 再请求一个构建出来的静态文件：证明第 6 步拷过去的 .next\static 真的被服务出来了（不然页面会没样式、没交互）。
            $chunk = Get-ChildItem -LiteralPath (Join-Path $staticDst 'chunks') -Filter '*.js' -File -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($chunk) {
                $assetUrl = "http://127.0.0.1:$Port/_next/static/chunks/$([Uri]::EscapeDataString($chunk.Name))"
                try {
                    $r = Invoke-WebRequest -Uri $assetUrl -UseBasicParsing -TimeoutSec 10
                    Write-Host "$assetUrl -> $($r.StatusCode)"
                } catch {
                    throw "静态文件 $assetUrl 取不到：.next\static 没有被正确拷到 standalone 目录。"
                }
            }
        } else {
            Write-Host "网站服务 $webName 尚未注册，跳过。"
        }
        if ($workerService) {
            Start-Sleep -Seconds 3
            if ((Get-Service -Name $workerName).Status -ne 'Running') { throw "服务 $workerName 没有在运行，看 $logDir\worker.err.log。" }
            Write-Host "$workerName 运行中"
        }
    } finally {
        Pop-Location
    }

    Write-Host ''
    Write-Host '更新完成。' -ForegroundColor Green
    if (-not $hasServices) { Write-Host '下一步（首次部署）：以管理员身份运行 deploy\windows\install-services.ps1 注册并启动服务。' }
} catch {
    Write-Host ''
    Write-Host "更新失败：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host '服务可能处于停止状态。排查后可重新运行本脚本；要回退版本见 deploy\windows\README.md「回滚」。' -ForegroundColor Red
    exit 1
}
