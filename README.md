# Panda Tably

单一连锁餐饮品牌（多门店）的在线订座 + 桌边扫码点单系统。

- **食客**（免注册）：在线订座、确认页、桌上扫码点单（多人共享购物车）。
- **分店员工**：桌态看板、预订管理（入座、改时间、改桌、取消、代客订座）、厨房出单、代客点菜、退菜、结账、估清、日结（经理）。
- **总部**：品牌统一菜单库、门店管理、跨店会员、经营看板（含菜品销量）。
- **通知**：订座确认 / 改期 / 取消通过 WhatsApp 发送（事务发件箱 + 常驻 worker）。

技术栈：Next.js 16（App Router，`cacheComponents`）+ TypeScript + Tailwind CSS v4 + shadcn/ui（base-ui）+ PostgreSQL 18 + Drizzle ORM + next-intl（英文 / 简体中文）+ Vitest。包管理器 pnpm。

> 设计与取舍的权威文档是 [`ARCHITECTURE.md`](ARCHITECTURE.md)（含每个模块的边界和已知限制），任务进度在 [`TASKS.md`](TASKS.md)，开发规则在 [`claude.md`](claude.md)。

## 本地开发

需要：Node.js 24、pnpm 12、Docker（跑本地数据库）。

```bash
pnpm install
cp .env.example .env     # 本地值开箱即用，与 compose.yaml 对应
pnpm db:up               # 起 PostgreSQL（端口 5433，同时建好测试库）
pnpm db:migrate          # 应用迁移
pnpm db:seed             # 示例数据：门店、桌台、菜单、税费、3 个测试员工账号
pnpm dev                 # http://localhost:3000
```

测试员工账号的邮箱和密码写在 `src/modules/auth/seed.ts`（`.test` 保留域名，仅开发库使用）。

### 常用脚本

| 命令 | 作用 |
|---|---|
| `pnpm dev` / `pnpm build` / `pnpm start` | 开发 / 生产构建 / 启动生产构建（`start` 在 standalone 输出下会有一条提示，仍可用于本机验证） |
| `pnpm check` | 提交前必跑：lint + 类型检查 + 全部测试 |
| `pnpm test` / `pnpm test:watch` | Vitest。只连 `TEST_DATABASE_URL` 指向的测试库，绝不碰开发库 |
| `pnpm e2e` | Playwright 端到端测试，见「端到端与验收测试」。第一次先 `pnpm exec playwright install chromium webkit`。用专用库 `panda_tably_e2e`，每次重建；`E2E_SKIP_BUILD=1` 跳过构建。端口 3200 被占会说明是谁占着（不会代为结束进程）。任何时刻都能跑：测试门店放在一个「现在约上午 10 点」的固定偏移时区 |
| `pnpm e2e:fast` | 同样的端到端用例分 3 份并行，约 2 分钟（`pnpm e2e` 约 4 分钟）。推送后 GitHub 会自动跑同一套（`.github/workflows/ci.yml`） |
| `pnpm local` | 本机一键运行生产构建（网站 + worker），见「本机一键运行」 |
| `pnpm demo` / `pnpm demo:start` | 重建演示库 `panda_tably_demo`（周五晚高峰现场，密码打印一次）/ 用它起开发服务器 |
| `pnpm perf:data` | 给性能测试库灌一年的数据（5 店、约 100 万订单行，约 40 秒）。只认库名带 `perf` 的库（如 `DATABASE_URL=…/panda_tably_perf pnpm perf:data`，库要先建好），**会清空那个库**；员工账号不能登录 |
| `pnpm db:up` / `db:down` | 起 / 停本地数据库容器 |
| `pnpm db:generate` | 改了某个模块的 `schema.ts` 后生成迁移文件 |
| `pnpm db:migrate` | 应用迁移（开发和生产都用它） |
| `pnpm db:studio` | Drizzle Studio（只在本机用，不要暴露） |
| `pnpm db:seed` | 示例数据，可重复执行。**生产环境默认拒绝运行**（见下） |
| `pnpm staff:create` | 创建员工账号（生产环境建第一个总部管理员用它） |
| `pnpm worker` | 通知 worker（常驻进程） |
| `pnpm backup` | 数据库备份（`pg_dump -Fc`，保留最近 N 份），见「备份与恢复演练」 |
| `pnpm backup:check` | 恢复演练：把最新备份恢复到临时库、核对行数、删掉临时库 |

### 端到端与验收测试

| 文件（`e2e/`） | 查什么 |
|---|---|
| `smoke.spec.ts` | 订座 → 入座 → 点单 → 出单 → 结账 → 清台、客人自助改时间和取消（中英）；订座 ≤ 4 次点击且 < 30 秒 |
| `ordering` / `reservations` / `menu` / `setup` / `hq` `.spec.ts` | 叫服务员与结账、时间轴订座与候位、订座管理页断线 / 登录过期 / 平板时钟不准、菜品照片与编辑器、开店清单、总部页与权限 |
| `acceptance.spec.ts` | 1024×768 不滚动看得见 ≥ 15 张桌、时间轴 ≥ 7 行；散客开台 ≤ 2 次点击；无选项的菜 1 次点击进购物车 |
| `a11y.spec.ts` | 食客页与员工主要页面：360 / 375 / 768 / 1024 无横向溢出、点按目标 ≥ 44px、axe 无严重问题（含弹层开着时）；订座到结账纯键盘走一遍 |
| `orders.spec.ts` | 员工代客点菜、退没出和已出的菜（客人页和厨房实时看到）、全退光后不收款关台；换桌后客人页说明新桌号、结账时账单变了要重新确认未出的菜 |
| `hours-impact.spec.ts` | 把有预订的那天设为休息：先列名单，确认后才保存 |
| `concurrency.spec.ts` | 两个浏览器同时：抢最后一张桌、同桌同时下单、两人安排同一组候位、收款时又下单 |
| `network.spec.ts` | 点单页断网、回信丢失不会丢购物车或重复下单；响应慢时出骨架屏 |
| `devices.spec.ts` | 只在真机引擎和尺寸上跑：iPhone（WebKit）和 Android（Chromium）走订座、扫码点单、叫服务员、看账单；iPad 横屏（WebKit）走登录、开台、出单、收款、时间轴、代客订座。顺带查输入框字号、横向滚动、矮屏上主按钮够得着 |

其他文件只跑桌面 Chromium。只跑真机用例（`E2E_SHOTS=目录` 可以顺手截图；目录要先建好）：

```bash
pnpm e2e --project=iphone --project=android --project=ipad
```

这几条经测试里现签证书的 https 代理访问应用（`e2e/https.ts`，要有 `openssl`），因为 WebKit 在 `http://localhost` 上不收带 `Secure` 的登录 cookie；应用的 cookie 设置没改。模拟器不等于真机：软键盘、刘海和底部横条的安全区、地址栏收放、静音键和后台打断后的提示音、常亮、系统日期选择器、扫码本身，都要拿真手机和平板看。

### 目录

```
src/modules/<域>/     auth、branches、branch-tables、hq-menu、members、notifications、privacy、qr-ordering、reservation、billing
                      每个模块有自己的 schema / service / components，只从 index.ts 出口被别的模块使用（ESLint 强制）
src/app/              页面与路由壳（薄）：[locale]/ 下是页面，api/ 下是接口
src/lib/              跨模块的基础设施：db、env（环境变量校验）、time、rate-limit 等
scripts/              seed、worker、create-staff
drizzle/              迁移文件（drizzle-kit 生成，进版本库）
messages/             界面文案：en.json、zh.json
```

## 本机一键运行（接近生产）

`pnpm dev` 是开发服务器；要在这台电脑上像正式环境那样用，跑：

```bash
pnpm db:up        # Docker Desktop 开着
pnpm local        # 生产构建 → 迁移 .env 里的库 → 起网站和通知 worker，http://localhost:3310
```

按 Ctrl-C 同时停掉两个进程。worker 意外退出会打印原因并自动重启；网站进程退出则整套停掉。数据库连不上、端口被占、迁移失败时直接说明原因，不启动任何进程。

| 参数 | 作用 |
|---|---|
| `--demo` | 改用演示库 `panda_tably_demo`，不碰自己的数据，不带 WhatsApp 凭据。先跑一次 `pnpm demo`（员工密码打印一次）。演示现场的时间是相对造数据那一刻的：想看「正忙的晚市」，看之前重跑 `pnpm demo`（会清掉演示库） |
| `--lan` | 监听局域网，二维码指向本机的局域网地址，同一 Wi-Fi 的手机能扫码点单。限制见下 |
| `--skip-build` | 直接启动上一次的构建，约 1 秒起来 |
| `--port N` | 端口，默认 3310；也可以在 `.env` 写 `LOCAL_PORT` |

- 产物全在项目的 `.local/`（不进版本库），和 `.next` 分开，所以开发服务器不用停。`.local/` 里没有 `.env`，密钥只通过进程环境变量传。删掉它只是下次要重新构建。另一个 `pnpm local` 还在跑时不能重建（换端口加 `--skip-build` 可以）。
- 改了代码要重跑 `pnpm local`（不带 `--skip-build`）才生效。
- **数据备份**：`pnpm local`（不带 `--demo`）用的就是 `.env` 里的库，`pnpm backup` 备的也是它，应用开着也能备。备份默认写到项目里的 `backups/`（不进版本库），要再复制到这台电脑之外；恢复步骤见「备份与恢复演练」。
- **开机自动启动**：脚本不装任何开机启动项或系统服务。需要的话自己用 macOS 的 launchd（或「登录项」）调 `pnpm local --skip-build`，并确保 Docker Desktop 也随开机启动。

### `--lan` 走的是明文 http

同一个网络里的任何人都能打开订座页、点单页和员工登录页，只在信得过的 Wi-Fi 上用。另外：

- **员工只能在这台电脑上经 `http://localhost:3310` 登录。** 别的设备登录看似成功，下一步就被踢回登录页：登录 cookie 带 `Secure` 属性，浏览器在局域网 http 地址上不保存它。没有放开这一条；要在平板上用员工端，得配 HTTPS（见「部署」）。
- 食客点单、订座照常。订座成功页的「分享 / 复制链接」和点单页的屏幕常亮在 http 下不可用。
- 电脑换了网络、IP 变了要重启，桌上的二维码也要重打。
- 生产模式本来要求 `APP_URL` 是 https。`pnpm local --lan` 会设 `ALLOW_LAN_HTTP=1`，只放行私网 IPv4 的 http 地址；正式部署不要设它。

## 环境变量

所有变量只在服务端读取，**没有任何 `NEXT_PUBLIC_` 变量**，密钥不会进前端代码或构建产物。完整清单、含义和取值规则见 [`.env.example`](.env.example)；校验逻辑在 `src/lib/env.ts`：服务启动（`src/instrumentation.ts`）和 worker 启动时统一校验，缺失或非法的变量名会一次性列出（不回显取值），进程直接退出。

必填：`DATABASE_URL`；生产环境另外必须有 `APP_URL`（https 地址）。其余（WhatsApp、worker 调度）都有默认值或不设置即关闭。

## 数据库迁移

```bash
pnpm db:migrate
```

**每次部署新版本，先迁移、再启动新代码。** 迁移文件在 `drizzle/`，只往前走；`compose.prod.yaml` 里的 `migrate` 服务在 app 和 worker 之前自动跑完并退出（迁移失败则 app / worker 不会启动）。改表结构的流程：改模块的 `schema.ts` → `pnpm db:generate` → 检查生成的 SQL → `pnpm db:migrate` → 提交迁移文件。

## 示例数据与第一个管理员

- 开发：`pnpm db:seed`，可重复执行，不会产生重复数据。
- 生产：**不要跑 seed**。它会把演示账号的密码重置成公开的测试密码；`NODE_ENV=production` 时脚本直接拒绝，只有显式加 `--allow-production` 才会执行（仅用于临时预发布环境）。
- 生产建第一个总部管理员（**只有第一个**需要命令行；之后的账号都在后台界面里管，见下）：

  ```bash
  read -s STAFF_PASSWORD && export STAFF_PASSWORD      # 密码不走命令行参数，不会进 shell 历史
  STAFF_EMAIL=owner@example.com STAFF_NAME="老板" pnpm staff:create
  # 分店经理 / 员工：另加 STAFF_ROLE=branch_manager|branch_staff 和 STAFF_BRANCH_SLUG=<门店 slug>（先在总部后台建好门店）
  ```

  容器部署见「部署」→「首次部署」第 5 步。
- 之后的员工账号在后台界面里管：总部管理员打开「员工账号」（`/hq/staff`）可以新建、改角色 / 门店、停用 / 启用、重置密码；分店经理在本店的「员工账号」（设置里）管理本店员工，只能管 `branch_staff`，不能建经理、不能管别的门店。停用账号和重置密码都会让对方当前的登录立刻失效。不能停用或降级自己，也不能让系统里一个启用的总部管理员都不剩。没有「忘记密码」自助流程：忘了就请管理员重置。命令行建号仍然可用，作为界面进不去时的后手。
- 门店、桌台、菜单、税费规则、营业时段都在后台界面里配置。

## 通知 worker

订座确认、改期、取消通知先写进数据库的 `notification_outbox`（和预订在同一个事务里），由 worker 取出来投递。**没有 worker，通知会一直停在 `pending`。**

```bash
pnpm worker
```

- 没配置 `WHATSAPP_ACCESS_TOKEN` + `WHATSAPP_PHONE_NUMBER_ID` 时只打日志（手机号只留后 4 位），什么也不会发出去；配置后用 WhatsApp Cloud API 发送，且**只发审核通过的模板消息**，每类通知要配自己的模板名（`WHATSAPP_TEMPLATE_*`），没配的那类只记日志，worker 启动时会列出来。
- 每隔 `WORKER_POLL_INTERVAL_MS`（默认 5 秒）取一批（`WORKER_BATCH_SIZE`，默认 20）；批满说明可能还有积压，立刻再取。失败按 1、2、4、8 分钟退避，共 5 次，用尽或永久失败进 `dead`（原因在 `last_error`，目前没有重发 dead 的界面）。
- 启动时和每小时顺带清理：过了营业日的候位个人信息、过期的登录会话。
- 收到 `SIGTERM` / `SIGINT` 后发完正在发的那一条就退出，不再领新的；数据库暂时连不上时记日志并退避重试，不会退出。可以同时跑多个 worker：每条先领取（租约约 75 秒）再发送，正常运行时同一条不会发两次；发送途中进程崩溃的，租约到期后重发。订座开始时间过了 15 分钟的通知不再发（停机很久再启动也不会补发旧消息），记录留在发件箱里（`dead`，`last_error` 以 `expired` 开头）。发送在数据库事务之外，渠道再慢也不占连接。
- 保证「至少一次」投递：worker 恰好在「已发出、未提交」之间崩溃，同一条可能重发一次。
- 确认 / 改期通知里会带 `<APP_URL>/book/r/<订座编号>` 链接（设置了 `APP_URL` 才有）。

### WhatsApp

- **入站状态回调**：`POST /api/notifications/whatsapp/status`。带 `X-Hub-Signature-256` 头时，用 `WHATSAPP_APP_SECRET` 对**原始请求体**做 HMAC-SHA256 验签（常数时间比较）；不带时用 `x-webhook-secret` 头和 `WHATSAPP_WEBHOOK_SECRET`。两种密钥都没配置返回 503。Meta 配置回调地址时的 GET 握手用 `WHATSAPP_VERIFY_TOKEN`。
- **只发模板消息**：商家主动发给「24 小时内没联系过商家」的客人，Meta 只允许发**事先审核通过的模板消息**，所以适配器（`src/modules/notifications/whatsapp-cloud.ts`）只发模板，不发纯文本。没有可用模板，通知就发不出去。适配器没有对真实服务调用过（单元测试用注入的 fetch 验证了请求格式和错误分类），第一次联调请先用 Meta 的测试号码。

#### 怎么申请 WhatsApp 模板

1. 在 [Meta Business Suite / WhatsApp Manager](https://business.facebook.com/) 里进入你的 WhatsApp Business 账号 → **消息模板（Message templates）** → 新建。
2. **类别选「Utility（实用）」**（订座确认、改期、取消都是对客人已有订单的通知）。**不要写任何促销内容**，否则 Meta 可能把它重新归类成「Marketing」，价格更高、也更容易被拒。
3. **每个模板名各提交两个语言版本**：English（`en`）和 Chinese (CHN)（`zh_CN`）。模板名相同、语言不同——客人是哪个语种就发哪个版本；缺一个版本，那个语种的客人会收到「模板不存在」错误（132001）。
4. 正文里用 `{{1}}` `{{2}}` … 作为变量，**顺序和下面的参数表完全一致**，提交时 Meta 要求为每个变量填示例值。Meta 的规则：正文不能以变量开头或结尾（所以下面的建议正文都以文字收尾）、两个变量不能紧挨着。
5. 审核通过（状态 Approved，通常几分钟到一天）后，把三个模板名填进 `.env.prod`，重启 worker：

   ```
   WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED=tably_reservation_confirmed
   WHATSAPP_TEMPLATE_RESERVATION_RESCHEDULED=tably_reservation_rescheduled
   WHATSAPP_TEMPLATE_RESERVATION_CANCELLED=tably_reservation_cancelled
   ```

   语言代码默认 `en` / `zh_CN`，Meta 后台显示的语言代码不同时用 `WHATSAPP_LANGUAGE_EN` / `WHATSAPP_LANGUAGE_ZH` 改。配了确认 / 改期模板还必须设置 `APP_URL`。worker 启动日志会列出「还没配模板名、只记日志」的通知类型。
6. 先等模板通过再放开订座：模板还在审核时产生的通知，会因为「模板不存在 / 未批准」进 `dead`，通过后不会自动补发。

**参数表**（顺序不能变；模板名下面是建议名，可以自己起，起好填进环境变量即可）：

| 通知 | 建议模板名 | {{1}} | {{2}} | {{3}} | {{4}} | {{5}} |
|---|---|---|---|---|---|---|
| 订座确认 | `tably_reservation_confirmed` | 客人姓名 | 门店名 | 日期时间（门店时区） | 人数 | 订座链接 |
| 订座改期 | `tably_reservation_rescheduled` | 客人姓名 | 门店名 | **新**日期时间 | 人数 | 订座链接 |
| 订座取消 | `tably_reservation_cancelled` | 客人姓名 | 门店名 | **原定**日期时间 | - | - |

日期时间按语种格式化，例如英文 `Fri, 18 Dec, 7:00 pm`、中文 `12月18日周五 19:00`；订座链接是 `<APP_URL>/book/r/<订座编号>`。

**建议正文**（Category = Utility；英文用语言 English，中文用 Chinese (CHN)）：

- 订座确认
  - en：`Hi {{1}}, your table at {{2}} is confirmed for {{3}}, party of {{4}}. You can view or manage your booking here: {{5}} We look forward to seeing you!`
  - zh_CN：`{{1}}您好，您在{{2}}的订座已确认：{{3}}，{{4}}位。查看或管理订座：{{5}} 期待您的光临！`
- 订座改期
  - en：`Hi {{1}}, your booking at {{2}} has been moved to {{3}} for {{4}} guests. See the new details here: {{5}} If this time does not work for you, please reply to this message.`
  - zh_CN：`{{1}}您好，您在{{2}}的订座已改到{{3}}，{{4}}位。查看最新详情：{{5}} 如果这个时间不方便，请回复本消息。`
- 订座取消
  - en：`Hi {{1}}, your booking at {{2}} on {{3}} has been cancelled. We hope to see you another time.`
  - zh_CN：`{{1}}您好，您在{{2}}、{{3}}的订座已取消。期待下次光临。`

通知失败时，原因写在 `notification_outbox.last_error`，形如 `WhatsApp template missing / not approved / parameters mismatch (HTTP 404, code 132001, template …/zh_CN)`。模板类、号码类错误是永久失败（直接 `dead`）；限流、令牌过期、Meta 服务故障会按 1、2、4、8 分钟退避重试。原因里不会出现令牌，也不会出现完整手机号。

## 部署（自托管 Docker）

目标：一台装了 Docker 的 Linux 服务器（Docker Engine 25 以上，带 `docker compose` 插件；另需 git、openssl）+ 一个域名。下面整套步骤在 Mac 上实际演练过（`compose.prod.yaml`、`Dockerfile`、`docker/backup.sh`）；**没有**在真的 Linux 服务器和真域名上跑过。

`compose.prod.yaml` 起五个服务：`db`（PostgreSQL 18）、`migrate`（迁移，跑完就退出）、`app`（网站，只监听 `127.0.0.1:3000`）、`worker`（通知）、`backup`（每天备份）。项目名固定是 `panda-tably-prod`，和本地开发库（`panda-tably`）分开。

### 首次部署

1. 把域名的 DNS 指到服务器，放行 80 和 443 端口。
2. 拿代码，写环境变量文件（域名换成自己的）：

   ```bash
   git clone <仓库地址> /srv/panda-tably && cd /srv/panda-tably   # /srv 要有写权限
   cp .env.example .env.prod && chmod 600 .env.prod
   echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" >> .env.prod
   echo "APP_URL=https://book.example.com" >> .env.prod
   ```

   `.env.prod` 里有密钥，不进版本库；另存一份到安全的地方。要真发 WhatsApp 再填 `WHATSAPP_*`（见 `.env.example`）。
   **数据库密码只在第一次启动时写进数据库**，之后改 `.env.prod` 里的 `POSTGRES_PASSWORD` 不会改数据库密码，只会让迁移报 `password authentication failed`。
3. 本节后面的命令都用 `dc` 这个简写，**每次新开终端先执行一次**：

   ```bash
   cd /srv/panda-tably
   alias dc='docker compose -f compose.prod.yaml --env-file .env.prod'
   ```

4. 构建并启动：

   ```bash
   dc up -d --build --wait
   dc ps          # app、worker、db、backup 都应是 healthy
   curl http://127.0.0.1:3000/api/health     # {"status":"ok"}
   ```

   失败时看 `dc logs migrate app worker`：缺变量、变量非法、数据库密码不对都会写明原因。
5. 建第一个总部管理员（之后的账号在后台界面里管）。密码 10 位以上，输入时不显示：

   ```bash
   read -rs STAFF_PASSWORD && export STAFF_PASSWORD
   dc run --rm -e STAFF_EMAIL=owner@example.com -e STAFF_NAME="老板" -e STAFF_PASSWORD worker node --import tsx scripts/create-staff.mts
   unset STAFF_PASSWORD
   ```

6. HTTPS 反向代理。按 [Caddy 官方说明](https://caddyserver.com/docs/install)把 Caddy 装在**服务器本机**（不是容器里），`/etc/caddy/Caddyfile` 写成：

   ```
   book.example.com {
       encode zstd gzip
       reverse_proxy 127.0.0.1:3000
   }
   ```

   然后 `sudo systemctl reload caddy`，证书自动申请和续期。应用的登录、订座限流靠 `X-Forwarded-For` 里的客户端 IP：Caddy 默认会写入真实地址并丢掉客户端伪造的，不要加 `trusted_proxies`。
7. 验证：`curl https://book.example.com/api/health` 返回 `{"status":"ok"}`；浏览器打开 `/login` 用管理员登录，在后台建门店、桌台、菜单、税费和营业时段。
8. 把备份复制到这台机器之外（见下面「备份」）。**这一步不做，等于没有备份。**

容器日志每个服务最多保留 5 × 10 MB；容器崩溃或服务器重启后会自动起来（前提是 Docker 开机自启：`sudo systemctl enable docker`）。

### 备份

`backup` 服务每天 19:00 UTC（新加坡凌晨 3 点，`BACKUP_HOUR_UTC` 可改）把数据库备到 `/srv/panda-tably/backups/`，保留最近 14 份（`BACKUP_KEEP`，手动备的也算在内）；首次启动和停机错过时会立刻补一份。要换目录在 `.env.prod` 里设 `BACKUP_DIR=/绝对路径`。备份文件属于 root、只有 root 能读（里面有客人手机号和员工密码哈希）。超过 25 小时没有新备份，`dc ps` 里 `backup` 会变成 `unhealthy`，原因看 `dc logs backup`。

```bash
dc run --rm backup once        # 现在备一份
sudo ls -lh backups            # 看有哪些
```

**异地副本**要自己配，例如 `sudo crontab -e` 里每小时同步一次（先给 root 配好到备份机的 SSH 密钥；不要加 `--delete`）：

```cron
15 * * * * rsync -a /srv/panda-tably/backups/ user@backup-host:panda-tably-backups/
```

### 部署前检查

带迁移的版本，先在线上数据的副本上跑一遍迁移，再动正式库。在服务器上按顺序做（`dc` 的定义见「首次部署」第 3 步）：

1. **要部署的提交 CI 全绿。** 记下线上版本号（`git rev-parse --short HEAD`），`git fetch` 后看这次带不带迁移和新环境变量：`git diff --stat HEAD origin/main -- drizzle .env.example compose.prod.yaml`。
2. **磁盘够用**：`df -h /`，至少留出一个数据库加一套新镜像的空间。
3. **现在备一份，并恢复到演练库**（不碰正式库，打印出每张表的行数，留着对照）：

   ```bash
   dc run --rm backup once
   dc run --rm backup restore                      # 列出备份，取最新的文件名
   dc run --rm backup restore <文件名> drill_check
   ```

4. **在演练库上跑新版本的迁移**：

   ```bash
   git pull && dc build                            # 只构建，网站照常运行
   dc run --rm migrate sh -c 'DATABASE_URL="${DATABASE_URL%/panda_tably}/drill_check" node --import tsx scripts/migrate.mts'
   ```

   要看到「数据库迁移完成」。失败时整批迁移撤销，不用清理；先解决问题，不要继续升级。
5. **对照行数**：下面的结果应和第 3 步一致（新表是 0 行，迁移记录变多）。对完删掉演练库。

   ```bash
   dc exec -T db psql -U panda -d drill_check -AtF ' ' -c "select tablename, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', tablename), false, true, '')))[1]::text from pg_tables where schemaname='public' order by 1"
   dc exec -T db dropdb -U panda drill_check
   ```

6. **挑打烊后做「升级」**，做完检查：`curl` 健康接口返回 ok；员工能登录；看板、出单页能打开；扫一桌下一单、出菜、结账、关台。已经开着的点单页、看板、出单页让大家刷新一次。

Windows 部署用 `deploy/windows/update.ps1`，它会停服务、备份、迁移、构建再启动；上面第 1、6 步同样适用。

### 升级

```bash
dc run --rm backup once
git rev-parse --short HEAD     # 记下当前版本号，回滚要用
git pull
dc build                       # 网站照常运行
dc run --rm migrate            # 失败就停在这里：迁移整体撤销，网站还在跑旧版本
dc up -d --wait                # 换上新版本，中断几秒
```

不要直接用 `dc up -d --build` 升级：迁移一旦失败，旧的网站和 worker 已经被换下，网站会停着。

### 回滚

```bash
git checkout <升级前记下的版本号>
dc up -d --build --wait
```

迁移只往前走，回滚代码**不会**撤销数据库改动；旧代码通常能在新表结构上运行，但不保证。跑不起来、或者数据被改坏了，就按下面恢复升级前那份备份（备份之后的订座和账单会丢）。以后再升级先 `git switch main`。

### 恢复

恢复总是先进一个**新库**并逐表列出行数，确认后再改名换上；原来的库改名保留，不删。

```bash
dc stop app worker backup                      # 停止写入
dc run --rm backup restore                     # 不带文件名：列出现有备份
dc run --rm backup restore panda_tably_20260101T190000Z.dump panda_tably_new
# 核对打印出来的行数，没问题再换上（panda_tably_before_restore 已存在的话换个名字）
dc exec -T db psql -U panda -d postgres -c 'alter database panda_tably rename to panda_tably_before_restore' -c 'alter database panda_tably_new rename to panda_tably'
dc up -d --wait                                # 备份比代码旧时，迁移会自动补上
```

**换了一台新服务器**：按「首次部署」做到第 3 步 → 把备份文件放进 `backups/` → `dc up -d --wait db` → 上面从 `dc run --rm backup restore` 开始的步骤 → 第 6、7 步。

**恢复演练**（每季度一次，不影响正在运行的网站）：`dc run --rm backup restore <最新的文件> drill_check`，看行数，做完 `dc exec -T db dropdb -U panda drill_check`。最好再把备份拷到另一台机器上按「换了一台新服务器」完整做一遍，记下耗时。

### 以前用旧项目名 `panda-tably` 部署过

早先的 `compose.prod.yaml` 项目名是 `panda-tably`（已知没有人部署过）。换名后直接启动会得到一个**空库**，旧数据还在 `panda-tably_pgdata` 卷里。要么以后每条命令都加 `-p panda-tably` 继续用旧名；要么搬过去：先用旧版本备份，`docker compose -p panda-tably -f compose.prod.yaml --env-file .env.prod down`（**不要加 `-v`**），再按「换了一台新服务器」恢复。开发机上的 `panda-tably` 是本地开发库，别动。

### 其他部署方式

**Windows 服务器**：见 `deploy/windows/README.md`（NSSM 注册服务、更新脚本、Caddy、备份任务；脚本没有在 Windows 上实机验证过，该文档末尾有验收清单）。

**不用 Docker**：`pnpm install --frozen-lockfile && pnpm build && rm -f .next/standalone/.env*`（构建会把加载到的 `.env` 拷进 standalone 产物，里面有密钥，必须删掉，改由托管方注入环境变量），`pnpm db:migrate`，然后 `HOSTNAME=0.0.0.0 node .next/standalone/server.js`（先把 `public/` 和 `.next/static/` 拷到 `.next/standalone/` 下；`HOSTNAME` 不设成 `0.0.0.0` 而绑定 127.0.0.1 时，用别的主机名访问会陷入重定向循环）和 `pnpm worker`，各用 systemd 之类托管；环境变量由托管方注入。

### 安全与运维要点

- 必须走 HTTPS：员工会话 cookie 带 `Secure` 属性，http 下登不上。
- 安全响应头在 `next.config.ts`：CSP、`frame-ancestors 'none'`、`Referrer-Policy: strict-origin-when-cross-origin`（订座编号在 URL 里，不外泄给第三方）、`nosniff`、HSTS、`Permissions-Policy`。员工后台、登录、接口、桌边点单页（`/t/…`）、订座确认页（`/book/r/…`）带 `X-Robots-Tag: noindex`，`/robots.txt` 也禁止抓取。
- `GET /api/health`：数据库能 `select 1` 就返回 200，否则 503；响应只有状态，不带版本或错误详情。
- 限流（登录、订座、确认页）是进程内存里的：多开应用实例时每个实例各算各的。
- 数据库端口不对外发布；应用只监听 `127.0.0.1:3000`。

### 备份与恢复演练

Docker 部署看上面的「备份」和「恢复」，本节其余内容针对不用 Docker 的部署（直接装 Node 和 PostgreSQL，含 Windows）和本机。

订座和账单都在 PostgreSQL 里，**数据库就是全部家当**（代码在版本库、密钥在环境变量文件，丢了能重来；数据丢了就没了）。数据库所在的盘坏了、误删、勒索软件都会一起带走它，所以必须有独立于它的备份。

**备什么**：只备数据库 `panda_tably`（所有业务表和迁移记录）。另外自己留一份环境变量文件（`.env.prod` / `.env.production`）的离线副本——里面有数据库密码和 WhatsApp 凭据，但**不要**放进备份目录或版本库。

**多久一次、留多久**：每天一次（选打烊后），保留最近 14 份以上（`BACKUP_KEEP`，默认 14）；每次更新版本前也备一次（Windows 的 `update.ps1` 默认会做）。**备份文件必须再复制到这台机器之外**（另一台机器 / 对象存储 / NAS），这一步脚本不做，由你选工具。

**怎么备**：`pnpm backup [--dir <目录>] [--keep <份数>]`。用 `pg_dump -Fc --no-owner --no-acl` 生成 `<库名>_<UTC 时间>.dump`（目录默认 `BACKUP_DIR`，再默认 `./backups`），先写 `.partial` 成功后改名，不覆盖已有文件，成功后只保留最近 N 份。连接串取 `DATABASE_URL`，通过 `PG*` 环境变量交给 `pg_dump`（不进命令行、不打印）。备份里有客人手机号和员工密码哈希，所以新写的文件（和脚本自己新建的目录）只有属主能读（Linux / macOS；要别的账号来拷走，用属主账号拷或自己放开权限）。`pg_dump` 不在 PATH 里（Windows）设 `PG_BIN_DIR`；`pg_dump` 版本不能低于服务器版本（本项目用 PostgreSQL 18）。退出码：0 成功、1 备份失败、2 配置 / 参数有误，可直接给任务计划 / cron 判断。

定时执行：

- **Windows**：`deploy/windows/register-backup-task.ps1`（任务计划程序，每天定点，SYSTEM 账号），见 `deploy/windows/README.md`。
- **Linux 直接装了 Node 和 pg 客户端**（cron，用户 crontab）：

  ```cron
  # 每天 03:00 备份；日志追加到文件，失败时能在里面看到原因
  0 3 * * * cd /srv/panda-tably && /usr/bin/env pnpm -s backup --dir /var/backups/panda-tably >> /var/log/panda-tably-backup.log 2>&1
  ```

**怎么恢复**：先停应用和 worker（避免恢复期间有新写入），新建一个**空库**恢复进去，确认没问题后让 `DATABASE_URL` 指向它。

在装了 PostgreSQL 客户端的机器上（含 Windows）：`pg_restore --no-owner --no-acl --exit-on-error -h 127.0.0.1 -U panda -d <空库> <文件>`；Windows 版本见 `deploy/windows/README.md`「回滚」。恢复后再 `pnpm db:migrate`（备份比当前代码旧时补上新迁移），启动应用，打开 `/api/health` 和后台确认数据都在。

**恢复演练（备份没验证过就等于没有）**：

1. `pnpm backup`，然后马上 `pnpm backup:check`。后者取目录里最新的一份，恢复到 `DATABASE_URL` 所在服务器上的临时库（名字以 `restorecheck_` 开头，账号需要 `CREATEDB` 权限），逐表核对 `count(*)`（所有业务表 + 迁移记录表），不管成败都删掉临时库；一致返回 0，不一致或恢复失败返回 1 并列出有差异的表。源库只读，不会被改动。
2. 备份是几小时前拍的、源库之后又有了新订座，行数自然对不上：加 `--lenient`（只查缺表和迁移记录是否一致，不比业务表行数）。严格模式适合紧跟在备份之后、或在低峰期跑。
3. 自动检查只证明「备份能完整还原、行数对得上（`--lenient` 时只证明表齐全）」，不证明业务可用。每季度至少做一次**完整演练**：把备份拷到另一台机器 / 另一个空库，按上面「怎么恢复」恢复，用它起一份应用（`DATABASE_URL` 指向恢复出来的库、端口换一个），登录后台看门店、桌台、最近的订座和账单是否都在；记录耗时，这就是真出事时的恢复时间。
4. 把演练时间和结果记下来（谁、哪一份备份、耗时、问题）。

使用托管数据库的话，直接开它的自动备份和时间点恢复，并同样演练一次。

## 如何新增一个语种

以新增马来语 `ms` 为例：

1. `src/i18n/routing.ts` 的 `locales` 加 `"ms"`。
2. 复制 `messages/en.json` 为 `messages/ms.json` 并翻译。键必须与 `en.json` 完全一致，`src/i18n/messages.test.ts` 会检查。
3. 补 WhatsApp 通知模板：`src/modules/notifications/templates.ts` 里每个模板的 `Record<Locale, …>` 加 `ms`（不补会通不过类型检查，不会悄悄回落成别的语言）。
4. 让品牌启用它：更新 `brand_settings.supported_locales`，加上 `'ms'`（目前没有后台界面，直接改库，例如 `UPDATE brand_settings SET supported_locales = array_append(supported_locales, 'ms');`）。
5. 总部在后台菜单编辑器里补菜名、描述等业务内容的翻译；漏译的内容自动回落到默认语种，不会出现空白。
6. `pnpm check`。语种名用 `Intl.DisplayNames` 显示，语言切换组件不用改。

URL 永远不带语种前缀；语种来自 `NEXT_LOCALE` cookie → `Accept-Language` → 默认语种 `en`。

## 角色与权限

| | 食客（免登录） | 分店员工 | 分店经理 | 总部管理员 |
|---|---|---|---|---|
| 订座页 `/book/…`、确认页 `/book/r/<编号>`、桌边点单 `/t/<桌码>` | 可以 | 可以 | 可以 | 可以 |
| 本店桌态看板、预订管理、厨房出单、结账、估清 | — | 可以 | 可以 | 可以 |
| 代客点菜、退还没出的菜、应收 $0 时不收款关台 | — | 可以 | 可以 | 可以 |
| 退已经出过的菜 | — | 不可以 | 可以 | 可以 |
| 本店菜品上下架 | — | 不可以 | 可以 | 可以 |
| 本店日结（打印、导出、更正当天账单的付款方式） | — | 不可以（403） | 可以 | 可以 |
| 本店设置（营业时段、订座规则、特殊日期、桌台与二维码、税费） | — | 不可以（403） | 可以 | 可以 |
| 别的门店 `/branch/<别家>/…` | — | 403 | 403 | 可以 |
| 总部后台 `/hq/…`（品牌菜单、门店、会员、经营看板） | — | 403 | 403 | 可以 |

权限由两道防线保证：`src/proxy.ts` 在渲染前按路径给出真实的 302 / 403；页面和 server action 内部再各自校验（`requireStaff`、`requireRole`、`requireBranchAccess`），所以直接调用 action 也越不了权。详见 `ARCHITECTURE.md` §11。管理后台、数据库控制台（Drizzle Studio）不会暴露给食客角色。

## 个人数据

- **存了什么**：食客订座时填的姓名和手机号（会员表、预订、WhatsApp 通知发件箱各一份）、预订备注。订座页提交按钮上方有一行告知：只用来确认订座和发送订座通知，保留 24 个月（不是必须勾选的框）。点单、账单不存个人信息。
- **保留期**：建议 24 个月，**本版本不会自动删除**，到期要人手动处理。
- **怎么匿名化**：总部管理员 → 会员 → 打开这位会员 → 右上「匿名化」→ 阅读说明 → 「永久匿名化」。姓名变成 `Anonymised`、手机号变成不可发送的占位号，预订上的姓名 / 电话 / 备注和没发出的通知一并清掉；预订次数、时间、状态、账单金额保留，所以看板和报表数字不变。不可撤销，客人以后再订座会是一位新会员。这位客人还有未结束的预订（已确认且没结束、或正在用餐）时会拒绝，先取消或做完它们。每次操作在 `audit_log` 表里记一行（谁、何时、哪位会员，不含个人信息）。
- **不在范围**：数据库备份文件里匿名化之前的数据，要等那份备份被轮换掉（`BACKUP_KEEP`）；已经发到客人 WhatsApp 的消息不受影响。设计和规则见 `ARCHITECTURE.md` §39。
