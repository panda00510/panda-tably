# Windows 服务器部署包

在一台 Windows 机器上（本文按 Windows 11 / Windows Server 2022 写）把 Panda Tably 跑成两个 Windows 服务，前面放 Caddy 做 HTTPS，数据库用本机 PostgreSQL 18。

> **验证状态（请先读）**：这套脚本在 Mac 上只验证了「不依赖 Windows 的那部分逻辑」——迁移、构建、拷静态文件、删 standalone 里的 `.env`、`node server.js` 监听 `0.0.0.0` 并返回 `/api/health` 200 和静态文件 200、`pg_dump` / `pg_restore` 备份与恢复演练、Caddyfile 语法和 `X-Forwarded-For` 行为。**PowerShell 脚本本身、NSSM 注册服务、任务计划程序、Windows 防火墙、符号链接权限都没有在 Windows 上运行过**（Mac 上没有 `pwsh`，只做了人工审查和括号 / 引号配平检查）。第一次部署请按本文末尾的「首次部署验收清单」逐项确认，遇到问题以实际报错为准。

## 文件

| 文件 | 作用 |
| --- | --- |
| `update.ps1` | 部署 / 更新：停服务 → 安装依赖 → 备份数据库 → 迁移 → 构建 → 拷静态文件 → 删 standalone 里的 `.env*` → 起服务 → 健康检查（非 200 即失败退出） |
| `install-services.ps1` | 用 NSSM 注册 `PandaTablyWeb`（网站）和 `PandaTablyWorker`（通知 worker）两个服务；`-Uninstall` 删除 |
| `register-backup-task.ps1` | 在任务计划程序里注册每日备份任务；`-Unregister` 删除 |
| `Caddyfile.example` | Caddy 的 HTTPS 反向代理示例 |

## 运行时目录（应用目录之外）

```
C:\panda-tably\
  config\.env.production   环境变量文件（密钥都在这里，只有 SYSTEM 和管理员能读）
  logs\                    web.out.log / web.err.log / worker.out.log / worker.err.log / caddy-access.log
  backups\                 数据库备份 *.dump
```

代码放在哪都行；下文用 `$App` 指它，先在 PowerShell 里设一下：`$App = 'C:\apps\panda-tably'`。目录名可以用各脚本的 `-BaseDir`、`-AppDir` 参数改。

## 一、先决条件

以管理员身份打开 PowerShell，装好下面这些（版本以仓库为准）：

| 软件 | 版本 | 说明 |
| --- | --- | --- |
| Node.js | 24 LTS | https://nodejs.org ，装完重开 PowerShell，`node --version` 应是 v24.x |
| pnpm | 12.29.0 | `npm install -g pnpm@12.29.0`（要和 `package.json` 的 `packageManager` 一致） |
| PostgreSQL | 18 | EDB 安装包 https://www.postgresql.org/download/windows/ ，会注册服务 `postgresql-x64-18` |
| NSSM | 2.24 | https://nssm.cc ，解压后把 `win64` 目录加入 PATH |
| Caddy | 2.x | https://caddyserver.com/download ，放到 `C:\caddy\caddy.exe` |
| Git | 任意 | 拉代码和更新用（也可以直接拷代码目录） |

PowerShell 默认不让运行脚本，下面的命令都用 `-ExecutionPolicy Bypass` 绕过（只对这一次生效）；如果脚本是从网上下载 / 压缩包解出来的，先 `Get-ChildItem -Recurse deploy\windows | Unblock-File`。

**让符号链接能创建**：pnpm 的目录结构加上 Next standalone 输出会创建符号链接，Windows 默认只有管理员能建。到「设置 → 系统 → 开发者选项」打开**开发人员模式**（一次性），或者永远用管理员 PowerShell 跑 `update.ps1`。不然 `next build` 会在最后阶段报 `EPERM: operation not permitted, symlink`。

## 二、PostgreSQL（本机）

1. 安装时记住 `postgres` 超级用户密码，端口保持 5432。
2. 建业务库和专用账号（密码用随机十六进制，放进连接串不用转义）：

   ```powershell
   $b = New-Object byte[] 24
   [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
   $pw = ($b | ForEach-Object { $_.ToString('x2') }) -join ''
   $psql = 'C:\Program Files\PostgreSQL\18\bin\psql.exe'
   # 会提示输入 postgres 超级用户密码
   & $psql -h 127.0.0.1 -U postgres -c "CREATE ROLE panda LOGIN PASSWORD '$pw'"
   & $psql -h 127.0.0.1 -U postgres -c "CREATE DATABASE panda_tably OWNER panda"
   "DATABASE_URL=postgres://panda:$pw@127.0.0.1:5432/panda_tably"   # 抄进下一步的环境变量文件，然后关掉这个窗口
   ```

3. 只让本机访问数据库：`C:\Program Files\PostgreSQL\18\data\postgresql.conf` 里 `listen_addresses = 'localhost'`，确认 Windows 防火墙里没有放行 5432 的入站规则（见「防火墙」），改完重启服务 `Restart-Service postgresql-x64-18`。
4. 恢复演练要在同一台服务器上临时建库，所以业务账号需要 `CREATEDB`：`ALTER ROLE panda CREATEDB`。不想给的话，演练改用 `postgres` 账号的连接串临时跑（见「备份与恢复演练」）。

## 三、环境变量文件

```powershell
New-Item -ItemType Directory -Force C:\panda-tably\config, C:\panda-tably\logs, C:\panda-tably\backups | Out-Null
Copy-Item $App\.env.example C:\panda-tably\config\.env.production
notepad C:\panda-tably\config\.env.production
```

至少填（去掉行首的 `#`）：

- `DATABASE_URL`：上一步得到的那串。
- `APP_URL`：`https://你的域名`（不带结尾斜杠，必须 https，员工登录 cookie 带 `Secure`）。
- `PG_BIN_DIR=C:\Program Files\PostgreSQL\18\bin`：`pg_dump` 不在 PATH 里，备份脚本靠它找到。
- 要真发 WhatsApp 再填 `WHATSAPP_*`（见 `.env.example` 和根目录 README）。

**不要设 `PORT` 和 `HOSTNAME`**：它们由服务注册时设置（`-Port`，`HOSTNAME=0.0.0.0`），进程环境变量优先于文件，文件里写了也不生效。

这个文件必须放在应用目录之外（`install-services.ps1` 会拒绝应用目录里的路径）。`install-services.ps1` 会把它的权限收紧到只有 SYSTEM 和 Administrators。

**为什么 `HOSTNAME=0.0.0.0` 而不是 127.0.0.1**：Next standalone 绑 127.0.0.1 时，经反向代理用别的 Host 访问会陷入重定向循环。代价是 3000 端口监听所有网卡，所以必须靠防火墙保证它不对外开放（下面「防火墙」）。

## 四、首次部署

```powershell
cd $App    # 代码目录，例如 C:\apps\panda-tably
# 1. 安装依赖、迁移、构建（服务还没注册，会自动跳过停 / 起服务；首次备份是空库，很快）
powershell -ExecutionPolicy Bypass -File .\deploy\windows\update.ps1
# 2. 注册并启动两个服务（需要管理员）
powershell -ExecutionPolicy Bypass -File .\deploy\windows\install-services.ps1
```

`install-services.ps1` 做了这些：服务开机自启、进程崩溃 5 秒后自动重启（启动不满 10 秒就崩会被 NSSM 逐步拉长间隔）、日志追加写到 `C:\panda-tably\logs\` 并按 10 MB 或每天轮转（旧文件自动改名保留，**不会自动删除**，隔一阵清一下 `logs\`）、停服务时先发 Ctrl+C（worker 最多等 60 秒处理完当前一批）、本机有 PostgreSQL 服务时设为依赖。服务以 LocalSystem 运行（简单，但权限偏大；有条件可在服务管理器里改成专用低权限账号，并给它读环境变量文件、写日志目录的权限）。

### 建第一个管理员

```powershell
cd $App
$env:STAFF_EMAIL = 'owner@example.com'
$env:STAFF_NAME  = '老板'
$sec = Read-Host '密码（至少 10 位）' -AsSecureString
$env:STAFF_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
node --env-file=C:\panda-tably\config\.env.production --import tsx scripts\create-staff.mts   # 等价于 pnpm staff:create，但读生产环境变量文件
Remove-Item Env:STAFF_PASSWORD
```

默认建的是总部管理员（`hq_admin`）。之后在后台建门店、桌台、菜单。

## 五、HTTPS 反向代理（Caddy）

1. 域名 A 记录指向这台机器的公网 IP；路由器 / 云安全组放行 TCP 80 和 443（Caddy 要用 80 完成证书验证）。
2. `Copy-Item $App\deploy\windows\Caddyfile.example C:\caddy\Caddyfile`，把 `book.example.com` 换成你的域名。
3. 注册成服务并放行端口：

   ```powershell
   nssm install Caddy C:\caddy\caddy.exe run --config C:\caddy\Caddyfile
   nssm set Caddy AppDirectory C:\caddy
   nssm set Caddy Start SERVICE_AUTO_START
   Start-Service Caddy
   New-NetFirewallRule -DisplayName 'Caddy HTTP/HTTPS' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 80,443
   ```

**真实客户端 IP**：应用的限流（登录、订座、确认页）取 `X-Forwarded-For` 的最后一段（离应用最近的代理写的那个）。Caddy 默认会丢掉客户端自带的该请求头并写成真实连接地址，所以伪造不了——不要给 Caddy 加 `trusted_proxies`，除非前面还有你自己控制的代理。（Mac 上用 Caddy 官方镜像验证过：客户端发 `X-Forwarded-For: 6.6.6.6`，后端收到的是 Caddy 看到的真实地址。）

**用 IIS + ARR 代替 Caddy（参考，未验证）**：装 URL Rewrite 和 Application Request Routing；服务器级打开 ARR 代理；新建站点绑定域名和证书（证书需自己申请 / 续期，IIS 不会自动）；站点 `web.config` 做一条反向代理规则指向 `http://127.0.0.1:3000/{R:1}`，并且**必须覆盖** `X-Forwarded-For` 为连接地址：在 URL Rewrite 的 Server Variables 里允许 `HTTP_X_FORWARDED_FOR`，规则里把它设成 `{REMOTE_ADDR}`（ARR 默认是在客户端自带的值后面追加；应用只认最后一段并去掉端口号，但仍建议覆盖）。同时把 ARR 的「Preserve client IP」关掉或保持一致，勾选保留 Host 头（`preserveHostHeader`），并关闭响应缓冲。IIS 路线的细节你需要在实机上对着 IIS 管理器确认。

## 六、防火墙

目标：**对外只开 80 / 443（Caddy）；3000（网站）和 5432（数据库）只给本机用。** Windows 防火墙默认拒绝入站，没人建过放行规则就已经是封着的；下面是检查和兜底：

```powershell
# 看有没有谁放行了 3000 / 5432（有就删掉或收窄）
Get-NetFirewallPortFilter -Protocol TCP | Where-Object { $_.LocalPort -in '3000','5432' } |
  ForEach-Object { Get-NetFirewallRule -AssociatedNetFirewallPortFilter $_ } | Select-Object DisplayName, Enabled, Direction, Action
# 兜底：显式封外部对 3000 的访问（本机回环访问不受防火墙影响，Caddy 照常能连）
New-NetFirewallRule -DisplayName 'PandaTably block 3000' -Direction Inbound -Action Block -Protocol TCP -LocalPort 3000 -RemoteAddress 0.0.0.0-126.255.255.255,128.0.0.0-255.255.255.255
```

注意：第一次用 Node 监听端口时 Windows 可能弹「是否允许 node.exe 通过防火墙」——作为服务运行时通常不弹，万一弹了请点**取消 / 拒绝**。从另一台电脑 `Test-NetConnection 这台机器的IP -Port 3000` 应当失败。

## 七、验证

```powershell
Invoke-WebRequest http://127.0.0.1:3000/api/health -UseBasicParsing   # 本机：200 {"status":"ok"}
Invoke-WebRequest https://你的域名/api/health -UseBasicParsing         # 经 Caddy：200
Get-Service PandaTablyWeb, PandaTablyWorker, Caddy                    # 都是 Running
Get-Content C:\panda-tably\logs\worker.out.log -Tail 5                # 看到「[worker] 启动：…」
```

浏览器打开 `https://你的域名/login` 用管理员登录；`/` 页面样式正常（说明 `.next\static` 拷对了）。

## 八、更新

```powershell
cd $App
git pull                       # 或把新代码覆盖进来
powershell -ExecutionPolicy Bypass -File .\deploy\windows\update.ps1
```

`update.ps1` 会：停服务（更新期间网站不可用，一般几分钟）→ `pnpm install --frozen-lockfile` → 备份数据库到 `C:\panda-tably\backups` → 迁移 → 构建 → 把 `public\` 和 `.next\static\` 拷进 `.next\standalone\`（standalone 服务器自己不带它们，不拷页面会没样式）→ 删掉构建拷进 `.next\standalone\` 的 `.env*`（里面有密钥，删不干净就中止）→ 起服务 → 打 `/api/health` 要 200，再取一个静态 JS 要 200。任何一步失败都会红字报错并以退出码 1 结束，服务可能停着。`-SkipBackup` 可跳过备份（不建议）。构建本身用占位的数据库地址，不接触生产密钥。

## 九、回滚

- **只是代码有问题（迁移没改库，或改动向后兼容）**：把代码切回上一个版本（`git checkout <旧提交>`），再运行 `update.ps1` 重新构建并启动。
- **迁移已经改了库且新旧版本不兼容**：迁移是单向的，没有「反向迁移」。办法是用 `update.ps1` 更新前自动做的备份恢复数据库，再部署旧代码：

  ```powershell
  Stop-Service PandaTablyWeb, PandaTablyWorker
  $env:PGPASSWORD = '<panda 的密码>'
  $bin = 'C:\Program Files\PostgreSQL\18\bin'
  # 先建一个空库验证备份能用，再切换；或者直接覆盖：
  & "$bin\pg_restore.exe" --clean --if-exists --no-owner --no-acl --exit-on-error -h 127.0.0.1 -U panda -d panda_tably C:\panda-tably\backups\panda_tably_<时间>.dump
  Remove-Item Env:PGPASSWORD
  # 切回旧代码，运行 update.ps1 -SkipBackup（库已经是旧版本结构，迁移会是空操作）
  ```

  恢复会丢失备份之后的所有订座和点单，所以只在迁移确实坏了时用。

## 十、备份

```powershell
# 每天 03:00 备份，保留 21 份（SYSTEM 账号运行，管理员 PowerShell）
powershell -ExecutionPolicy Bypass -File .\deploy\windows\register-backup-task.ps1 -At 03:00 -Keep 21
Start-ScheduledTask -TaskName PandaTablyBackup                                           # 立刻跑一次
Get-ScheduledTaskInfo -TaskName PandaTablyBackup | Select-Object LastRunTime, LastTaskResult   # LastTaskResult 为 0 才算成功
```

脚本会把默认备份目录 `C:\panda-tably\backups` 的权限收紧到只有 SYSTEM 和 Administrators（里面有客人手机号和员工密码哈希）；用 `-BackupDir` 指定别的目录时不改权限，只提醒。拷到别处的任务要用这两类账号运行。

没有提供 `schtasks` 命令行写法：`schtasks` 不能给任务设置工作目录，而 `--import tsx` 要从应用目录解析，所以统一用上面的脚本（它调用的是 PowerShell 的 `Register-ScheduledTask`，并把工作目录设为应用目录）。

**备份文件只在这台机器上不算备份**：磁盘坏了、被勒索、被误删都会一起没。至少再拷一份到另一台机器 / 云盘（例如任务计划里加一条 `robocopy C:\panda-tably\backups \\NAS\panda-tably /E` 或用 rclone 同步到对象存储）。恢复演练的完整流程见根目录 README「备份与恢复演练」。

## 十一、故障排查

| 现象 | 原因 / 办法 |
| --- | --- |
| `pnpm build` 报 `EPERM: operation not permitted, symlink` | 没有创建符号链接的权限：打开「开发人员模式」或改用管理员 PowerShell，重跑 `update.ps1` |
| 脚本报「无法加载文件…因为在此系统上禁止运行脚本」 | 用 `powershell -ExecutionPolicy Bypass -File …` 运行；下载来的文件先 `Unblock-File` |
| `update.ps1` 提示找不到 `pnpm.cmd` | `npm install -g pnpm@12.29.0` 后重开 PowerShell |
| 备份报「找不到 pg_dump」 | 环境变量文件里加 `PG_BIN_DIR=C:\Program Files\PostgreSQL\18\bin` |
| `pg_dump: error: aborting because of server version mismatch` | 客户端工具版本比服务器旧；用同版本（18）的 `PG_BIN_DIR` |
| 服务启动后 `/api/health` 一直不是 200 | 看 `C:\panda-tably\logs\web.err.log`：`环境变量配置有误` 列出哪个变量不对；`db ping timed out` 是数据库连不上（服务没起 / 密码 / 地址错） |
| 启动报 `EADDRINUSE` / 端口被占用 | 别的程序占了 3000：`Get-NetTCPConnection -LocalPort 3000 \| Select OwningProcess` 找到进程；或改端口：`install-services.ps1 -Port 3100`，同时改 Caddyfile 里的 `127.0.0.1:3100`，`update.ps1 -Port 3100` |
| 登录后马上又回到登录页 | `APP_URL` 不是 https，或没有经 HTTPS 访问（cookie 带 `Secure`） |
| 页面没样式 / 按钮没反应 | `.next\static` 没拷进 standalone：重跑 `update.ps1`（它会检查静态文件能取到） |
| 改了环境变量文件没生效 | 服务启动时才读：`Restart-Service PandaTablyWeb, PandaTablyWorker` |
| 服务反复重启 | NSSM 日志在 `logs\*.err.log`；`Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='nssm'} -MaxEvents 20` |
| 经域名访问重定向循环 | 确认服务的 `HOSTNAME` 是 `0.0.0.0`（`nssm get PandaTablyWeb AppEnvironmentExtra`），Caddy 没有改写 Host |

## 首次部署验收清单（在 Windows 机器上做，这部分没有在 Windows 上验证过）

1. `update.ps1` 全程无红字退出码 0（含 pnpm install、构建；留意 `EPERM symlink`）。
2. `install-services.ps1` 无报错；`Get-Service PandaTablyWeb, PandaTablyWorker` 都是 Running；`nssm get PandaTablyWeb AppParameters` 里的路径引号正确。
3. `nssm get PandaTablyWeb AppEnvironmentExtra` 里**没有**任何密钥，只有 `NODE_ENV / NEXT_TELEMETRY_DISABLED / PORT / HOSTNAME`。
4. `icacls C:\panda-tably\config\.env.production` 只剩 SYSTEM 和 Administrators；`.next\standalone\` 下没有 `.env*`（`Get-ChildItem -Force`）。
5. `Test-NetConnection <本机局域网IP> -Port 3000` 从别的电脑连不上；经域名 HTTPS 能打开站点（如果加了「封 3000」的防火墙规则，确认 Caddy 经 127.0.0.1 仍然能连上网站——回环流量不受防火墙规则影响是按 Windows 的一般行为写的，没有实测；万一不是，删掉那条 Block 规则，依靠默认拒绝入站即可）。
6. 重启整台机器：两个服务自动起来、网站可访问。
7. 手工结束 node 进程（`Stop-Process -Name node -Force`）：约 5 秒后服务自动拉起。
8. `Stop-Service PandaTablyWorker` 后 `logs\worker.out.log` 里有「收到 SIGINT … 已退出」（Windows 上 Ctrl+C 能否传给 node 要实测；没有也只是被强杀，下一次启动会接着处理未发的通知）。
9. 备份任务手动跑一次，`LastTaskResult` 为 0，`backups\` 出现 `.dump`；然后做一次恢复演练。
10. 把 `update.ps1` 再跑一遍（带服务）：最后两行是 `/api/health -> 200` 和静态文件 `-> 200`。
