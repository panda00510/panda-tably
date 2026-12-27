# Panda Tably 架构设计

> 单品牌多门店的「在线订座 + 桌边扫码点单」系统。本文件是架构的权威文档；任务进度见 `TASKS.md`。
> 前提：新加坡场景，币种 SGD，门店时区 `Asia/Singapore`；界面与菜单内容中英双语，架构上可继续加语种（见第 8 节）。
> 第 2 节的决策已于 2026-12-16 全部按推荐确认；第 9 项（语言）改为「中英双语，从一开始就规划」。

---

## 1. Step 1：自我提问（边界与并发审计）

| # | 视角 | 尖锐问题 | 方案 |
|---|---|---|---|
| 1 | 恶意并发 | 两人同时抢最后一张桌（同一时段）怎么办？ | **数据库兜底，不靠应用锁**：`table_blocks` 表加 `EXCLUDE USING gist (table_id WITH =, during WITH &&) WHERE (active)`（`btree_gist` 扩展，`during` 为 `tstzrange`）。后到的事务直接撞约束 → 捕获 `23P01` → 换下一张候选桌重试，全部失败返回 409 + 推荐相邻时段。没有竞态窗口，也不需要 Redis 锁。 |
| 2 | 服务员 | Walk-in 客人坐下了，但这张桌 1 小时后有预订？ | Walk-in 开台同样写一条 `table_blocks`（默认用餐时长），与预订走**同一个排他约束**。开台时若冲突，桌态看板直接提示「该桌 19:30 有预订」，可选换桌或缩短时长。 |
| 3 | 食客 | 同桌 4 人同时扫码加菜，购物车互相覆盖？ | 购物车按**桌台会话（table_session）共享、存服务端**，每次加/减是一条独立行操作（`INSERT`/按行 `UPDATE qty`），从不整车覆盖。每个操作带客户端生成的 `idempotency_key` 防网络重放。提交时把当前购物车行原子地转成一个「下单批次（order_round）」，用 `table_session.version` 乐观锁防双人同时点「提交」造成重复下单。其他手机通过轮询看到变化。 |
| 4 | 老板 / 食客 | 分店估清某菜时，食客购物车里已有该菜？ | 估清只改分店的 `branch_menu_items.sold_out`。购物车页轮询时把该行标灰「已售罄」；**提交时服务端再校验一次**，不可售的行逐行返回错误、整批拒绝提交（不悄悄删掉），让食客自己移除。已提交给厨房的不受影响。 |
| 5 | 恶意用户 | 有人把桌上 QR 拍照带回家，远程乱下单？ | QR 只含桌台的静态 token；**只有存在「已开台」会话才能下单**（开台方式见待拍板 #5）。清台即关闭会话，旧会话的购物车/下单全部失效。再叠加：每个会话下单频率限制、单批次数量上限。 |
| 6 | 恶意用户 | 脚本批量占座（假名假号把周末订满）？ | 按 手机号 + IP 限流；同一手机号同一门店同一天最多 N 个有效预订；未到店（no-show）记录挂在会员档案，超过阈值需人工确认。是否加 OTP / 押金见待拍板 #3。 |
| 7 | 老板 | 总部改价后，历史订单金额变了？ | 下单时把**菜名、单价、选项**快照进 `order_items`，账单只读快照，永不回查菜单表。 |
| 8 | 老板 | 级联税费的四舍五入差 1 分钱对不上账？ | 全程整数「分」计算；税费规则是有序列表（`branch_id × order_type`），每一步 `base = 小计 + 已累计费用`（级联）或 `base = 小计`（非级联），**每一步 half-up 取整到分**后再进下一步。纯函数 + 固定用例测试（例：堂食 $100 → SC $10.00 → GST 9% × $110 = $9.90 → 合计 $119.90）。 |
| 9 | 服务员 | 营业到凌晨 2 点，跨午夜的时段怎么算？ | 时段存为门店本地时间 + 门店时区，计算时转成 `timestamptz`；关门时间 ≤ 开门时间即视为跨日。所有时间入库一律 `timestamptz`。 |
| 10 | 食客 | 弱网下连点两次「确认订座」生成两条预订？ | 订座、下单接口都要求 `Idempotency-Key`，服务端唯一索引去重，第二次直接返回第一次的结果。 |
| 11 | 老板 | 一张大桌被拆/两张小桌拼成 8 人？ | 预订与桌台是多对多（`table_blocks` 一行一桌），拼桌 = 同一预订写多行 block，排他约束天然对每张桌生效。本期自动分配只做单桌；拼桌由店员在看板手动操作。 |

---

## 2. 业务决策（已确认）

括号里的推荐项均已确认采用，除第 9 项另有说明。

1. **ORM**：Drizzle 还是 Prisma？（**Drizzle**：排他约束、`tstzrange`、`SELECT … FOR UPDATE` 写起来是原生 SQL，Prisma 需要大量 raw SQL 绕过。）
2. **支付**：本期是否接在线支付？（**不接**：扫码点单 → 柜台/服务员结账，服务员在后台标记已付；以后接 Stripe / HitPay(PayNow) 见 §28。）
3. **订座防刷**：是否要求手机 OTP 或押金？（**都不要**：限流 + 每号上限 + no-show 记录，保住「30 秒免注册」。）
4. **桌台分配**：系统自动分配，还是食客选桌？（**自动分配**：按人数找容量最贴合的桌；店员可在看板改桌。）
5. **开台方式**：首次扫码自动开台，还是服务员开台后才能点单？（**服务员开台**：防远程下单最可靠；营业时段内可配置为「扫码自动开台」。）
6. **下单流转**：食客提交后直接进厨房，还是服务员确认？（**直接进厨房**，本期厨房端只做一个简单的出单列表页，不做打印机对接。）
7. **实时同步**：桌态看板 / 同桌购物车用轮询还是 SSE / WebSocket？（**轮询 3–5 秒**，够用且零基础设施；以后有需要换 SSE。）
8. **会员范围**：本期会员做到哪？（**按手机号识别 + 跨店消费/到店记录**，不做积分和储值。）
9. **语言**：~~先英文~~ → **已定：英文 + 简体中文从第一天起都做，可扩展到其他小语种**（方案见第 8 节）。
10. **部署**：Vercel + Neon/Supabase Postgres，还是 Docker 自托管？（**本地 Docker Postgres 开发**，部署目标 M5 再定。）

---

## 3. 技术栈

- Next.js（App Router）+ TypeScript（strict）+ Tailwind CSS + shadcn/ui
- 实际版本（M1.1 落地）：Next.js 16.5（Turbopack，`cacheComponents` 已开）、React 19.3、Tailwind 4.3、shadcn/ui（`base-nova` 风格，底层 Base UI）、Vitest 5
- PostgreSQL 18（本地 Docker，端口 5433），ORM：Drizzle（drizzle-orm 0.45 + drizzle-kit 0.31，驱动 `pg`）。详见第 9 节
- 多语言：next-intl（见第 8 节）
- 校验：Zod（API 入参 / 表单共用）
- 鉴权：仅员工登录（总部管理员 / 分店经理 / 分店员工）；食客全程匿名
- 测试：Vitest（纯函数与 service）+ Playwright（关键流程冒烟）
- 包管理：pnpm

各库具体 API 在落地时用 Context7 查最新文档再写。

---

## 4. 目录结构与模块边界

```
src/
  app/                         # 只做路由与页面拼装，不写业务逻辑
    [locale]/                  # 根布局所在；所有页面都在这一层下（URL 中不出现）
      (guest)/book/[branch]/     # C 端订座
      (guest)/t/[tableToken]/    # C 端扫码点单
      (staff)/hq/                # 总部后台
      (staff)/branch/[branchId]/ # 分店后台（桌态看板、估清、订座管理）
    api/                       # Route Handlers，薄壳，转调模块 service（不经过语种代理）
  modules/
    auth/            # 员工账号、角色、会话
    branches/        # 门店、营业时段、时区（被几乎所有模块依赖，所以单独拆出）
    hq-menu/         # 品牌菜单库、分类、选项；分店上下架与估清
    branch-tables/   # 区域、桌台、QR token、桌态、table_blocks（排他约束所在）
    reservation/     # 订座规则、可用时段计算、创建/改/取消预订
    qr-ordering/     # 桌台会话、共享购物车、下单批次
    billing/         # 税费规则、账单计算（纯函数）、结账
    members/         # 跨店会员（手机号）、到店/消费记录、no-show
    media/           # 图片处理与存储（菜品照片，§43）
    notifications/   # Outbox 表 + WhatsApp Webhook 适配器（本期 no-op/日志）
  components/ui/     # shadcn 组件（shadcn CLI 默认位置）
  lib/               # 通用工具：cn、金额、时间、幂等、限流…
    db/              # 连接池（index.ts）、公共列（columns.ts）、测试库迁移（test-global-setup.ts）
  i18n/              # routing（语种清单）、request、navigation、LocalizedText 工具
  proxy.ts           # 语种判断 + 内部改写到 [locale] + 员工路径的登录/权限拦截（Next 16 的中间件文件名）
messages/            # 界面文案：en.json、zh.json（新增语种 = 加一个文件）
drizzle/             # 迁移 SQL 与快照（drizzle-kit 生成，进版本库）
docker/initdb/       # 数据库首次初始化脚本（建测试库）
compose.yaml         # 本地 Postgres
```

每个模块内部：

```
modules/<name>/
  schema.ts        # 本模块自己的表（只有本模块可以读写这些表）
  service.ts       # 业务逻辑
  api.ts           # Zod 入参 + 给 route handler / server action 用的函数
  components/      # 本模块的 UI；components/index.ts 是界面出口
  index.ts         # 逻辑出口：service 函数、权限函数、类型（不含 UI）
  seed.ts          # 本模块的开发示例数据（可重复执行），由 scripts/seed.mts 按依赖顺序调用
```

**边界的强制手段**（已在 `eslint.config.mjs` 落地并验证）：`no-restricted-imports` 禁止 `@/modules/*/*` 深路径导入，并禁止模块内部用 `../<兄弟模块>/…` 相对路径。模块名单从 `src/modules/` 目录自动读取。外键可以跨模块存在（数据完整性），但**查询和写入只能通过对方 service**。

每个模块有两个出口，跨模块只能从这两处导入：
- `@/modules/xxx`（`index.ts`）：逻辑——service、权限判断、类型。proxy、脚本、测试都从这里拿。
- `@/modules/xxx/components`（`components/index.ts`）：界面组件，只给页面用。

分开的原因（M1.6 踩到的）：proxy 导入逻辑出口时，如果出口里混着页面组件，会把 next-intl 的页面运行时代码带进 proxy，构建直接失败。

两处例外：
- `schema.ts` 可以导入别的模块的 `schema`（只为声明外键，比如 `staff_users.branch_id` 引用 `branches.id`），其他文件不行。
- 测试文件为了造数据可以深路径导入，需逐行写 `eslint-disable-line` 并注明原因。

---

## 5. 核心数据模型（草案）

所有业务表都有 `brand_id int not null default 1`，并在 `(brand_id, …)` 上建索引。金额一律整数「分」。
面向食客的文字字段（菜名、描述、分类名、选项名、区域名、税费名）一律是 `jsonb` 的 `LocalizedText`（见第 8 节），下表不再逐一标注。

| 模块 | 表 | 关键字段 |
|---|---|---|
| auth | `staff_users` | email（品牌内唯一，存小写）, name, password_hash, role(`hq_admin`/`branch_manager`/`branch_staff`), branch_id（总部管理员必须为空、分店角色必须有，check 约束保证；删门店受限）, locale, is_active, last_login_at（M1.6 已落地） |
| auth | `staff_sessions` | token_hash（主键，只存 token 的 SHA-256）, staff_id（删员工级联删除）, expires_at（M1.6 已落地） |
| auth | `login_failures` | email, ip, at —— 登录限流用（M1.6 已落地） |
| branches | `brand_settings` | brand_id（主键）, default_locale, supported_locales `text[]`（M1.5 已落地） |
| branches | `branches` | slug（品牌内唯一，只允许小写字母、数字、连字符）, name, address, phone, timezone, is_active（M1.5 已落地） |
| branches | `branch_hours` | branch_id（删门店级联删除）, weekday（ISO 1=周一…7=周日）, opens_at, closes_at；一天可多段（M1.5 已落地） |
| hq-menu | `menu_categories` | name, sort_order；有菜品时不能删（M2.1 已落地） |
| hq-menu | `menu_items` | category_id, name, description, price_cents（≥0）, image_url（https 或本站 `/media/…`）, spice_level?, tags, allergens（§43）, option_groups（jsonb 选项组）, is_active（归档）, sort_order（M2.1 已落地） |
| hq-menu | `branch_menu_items` | 主键 (branch_id, item_id), enabled, sold_out, price_override_cents?；没有行 = 默认上架、未估清、总部价（M2.1 已落地） |
| branch-tables | `dining_areas` | branch_id, name, sort_order；有桌台时不能删（M2.4 已落地） |
| branch-tables | `dining_tables` | branch_id, area_id（和 branch_id 一起做复合外键，保证同店）, code, capacity_min/max, qr_token（唯一）, is_active（归档）；桌号只在在用的桌台里唯一。表名不叫 `tables`，避免和 SQL 里的概念混淆；`pos_x/pos_y`（M2.5 加，格子坐标，见第 19 节）（M2.4 已落地） |
| branch-tables | `table_blocks` | table_id, during `tstzrange`（半开、有限、非空，check 约束保证）, source(`reservation`/`walk_in`), ref_id（不建外键，指向别的模块的表）, active —— **排他约束**（M2.4 已落地） |
| reservation | `reservation_rules` | branch_id, slot_minutes, default_duration, max_party, booking_window_days |
| reservation | `reservations` | branch_id, guest_name, phone（E.164）, party_size, start_at, end_at, status(`confirmed`/`seated`/`completed`/`cancelled`/`no_show`), locale, idempotency_key（品牌内唯一）。占哪张桌由 `table_blocks.ref_id` 指回来，不存在本表（M3.2 已落地，迁移 0008，见第 21 节） |
| qr-ordering | `table_sessions` | branch_id（冗余，范围限定用）, table_id, status(`open`/`closed`/`cleared`), party_size, block_id（walk-in 占用）, opened_by, opened_at / closed_at / cleared_at；每桌最多一个活会话（M4.2 已落地，见第 22 节）。`cart_version`（共享购物车的版本号，M4.3 已落地，见第 24 节） |
| qr-ordering | `cart_lines` | session_id, item_id, options, quantity, note, client_key（加行幂等）；价格不存，按当时菜单现算（M4.3） |
| qr-ordering | `order_batches` / `order_lines` | 批次：session_id, seq, idempotency_key, subtotal, status；行：多语言菜名、选项名、单价、数量、行合计的快照（M4.3） |
| qr-ordering | `orders` / `order_items` | session_id, round_no；快照 name（完整 LocalizedText）/price/options |
| billing | `tax_rules` | branch_id, order_type(`dine_in`/`takeaway`), seq, name, rate_bp, cascading |
| billing | `bills` | session_id, subtotal, lines(jsonb 快照), total, status, paid_at |
| members | `members` / `member_visits` | phone(唯一), name；branch_id, visit_at, spend_cents, no_show |
| notifications | `notification_outbox` | channel(`whatsapp`), recipient, template, locale, params(jsonb), dedupe_key（品牌内唯一）, status(`pending`/`sent`/`dead`), attempts, next_attempt_at, last_error, provider_message_id, provider_status（M3.3 已落地，迁移 0008，见第 20 节） |

桌态（空桌 / 已订 / 用餐中 / 待清台）**不单独存**，由 `table_blocks` + `table_sessions` 实时推导，避免状态漂移。

---

## 6. 关键流程

**订座（C 端，目标 30 秒）**：选门店 → 选日期人数 → 可用时段（按规则 + 营业时间 + 已有 block 计算）→ 填姓名手机 → 提交。服务端事务内按容量排序候选桌，逐张尝试插入 `table_blocks`，撞约束换下一张；成功后写预订、写 outbox（WhatsApp 确认）；upsert 会员待 M5.1（members 模块还没有，见第 21 节）。

**扫码点单**：扫码 → 解析 `qr_token` → 找到开台会话（无则提示「请联系服务员开台」）→ 浏览菜单（分店可售视图）→ 加入共享购物车 → 提交批次（乐观锁 + 可售校验 + 幂等）→ 出单列表可见。

**结账**：服务员在看板点「结账」→ billing 读取会话全部订单快照 → 按 `tax_rules` 计算 → 生成账单 → 标记已付 → 关闭会话 → 桌态变「待清台」→ 清台后变「空桌」。

---

## 7. 设计规范

所有 token 定义在 `src/app/globals.css`。开发环境打开 `/dev/tokens` 可以看到全部样例（生产环境返回 404）。

**颜色**
- 品牌色：**班兰绿（pandan）** `--brand: oklch(0.52 0.12 155)`，约等于 #2E7D52。取自新加坡最常见的本地风味，也呼应熊猫的竹子。`primary`、`ring`、侧栏主色都指向它，**改品牌色只改这一处**。
- 中性色：纯灰（B 端 Linear / Vercel 式的克制底色）。
- 品牌浅底 `--brand-soft`（M1.7 加）：「营业中」这类正向状态的底色，上面的文字用 `text-brand`。
- 本期只有亮色主题，暗色主题需要时整套补齐（shadcn 原带的暗色变量已删除，避免和亮色漂移）。

**桌态**：原则是「有颜色 = 有事发生」

| 状态 | 中文 / 英文 | 颜色 | 类名 |
|---|---|---|---|
| free | 空桌 / Available | 中性灰，只有描边 | `bg-status-free-soft text-status-free-foreground` + `ring-1 ring-border` |
| reserved | 已订 / Reserved | 蓝 | `bg-status-reserved-soft text-status-reserved-foreground`，圆点 `bg-status-reserved` |
| dining | 用餐中 / Dining | 琥珀 | `…-dining-soft` / `…-dining-foreground` / `bg-status-dining` |
| cleaning | 待清台 / To clear | 紫 | `…-cleaning-soft` / `…-cleaning-foreground` / `bg-status-cleaning` |

- 绿色刻意不用于桌态，避免「空桌」和品牌色主按钮混淆。
- 状态永远配文字标签，不单靠颜色区分。状态名在 messages 的 `TableStatus` 命名空间。

**圆角与阴影**：圆角分三级 token：`--radius-control`（0.75rem，对应 `rounded-sm` 到 `rounded-xl`）、`--radius-card`（1rem，`rounded-2xl`）、`--radius-overlay`（1.5rem，`rounded-3xl` / `rounded-4xl`）。阴影 `shadow-xs / sm / md / float` 带一点品牌色相，不用通用的纯黑半透明；`shadow-float` 专给底部悬浮购物车等浮层。

**文字与格式**：Geist 字体，中文回落 PingFang SC。价格、时间、桌号用 `tabular-nums`（等宽数字，列对齐）。金额和时间一律用全局格式：`format.number(x, "price")` 显示为 `$6.80`；`format.dateTime(d, "time")` 英文显示为 `7:30 PM`、中文显示为 `19:30`。定义在 `src/i18n/formats.ts`，默认时区 Asia/Singapore。

**自动守门**
- `src/app/tokens.test.ts`：所有文字/背景配对的对比度必须 ≥ 4.5:1（WCAG AA）；所有颜色必须在 sRGB 色域内；品牌色和 3 个有色桌态之间色相至少差 40°。
- ESLint 规则禁止在组件类名里硬编码颜色：`bg-[#fff]`、`text-[oklch(…)]`、`bg-zinc-50`、`text-white` 等都会报错。`src/components/ui/`（shadcn 生成的第三方代码）不在检查范围内。

**布局约定**
- C 端：375px 优先、底部悬浮购物车、骨架屏、乐观更新的微交互。手指点按的主要操作至少 44px 高（`h-11` 或 `h-12`）；shadcn 按钮默认只有 32–36px，C 端页面要显式放大。
- B 端：中性灰底 + 品牌主色点缀；桌态看板以 1024×768 横屏平板为基准。

**后台外壳**（M1.7 已落地）
- 布局在 `src/app/[locale]/(staff)/layout.tsx`。宽度 ≥1024px（平板横屏、桌面）时左侧固定侧栏；更窄时改为顶栏加左侧抽屉，点导航后抽屉自动收起。
- 外壳组件在 `src/components/staff-shell/`。`staff-shell.tsx` 在服务端读当前员工和他能进的门店；`staff-nav.tsx` 在客户端负责高亮、切换、抽屉。
- 工作区由地址决定：`/hq` 是总部，`/branch/<id>` 是某家门店，刷新、分享链接都不会丢。
  - 总部管理员可在总部和所有门店之间切换，已停业门店也列出来，标「已停业」。
  - 分店角色只显示自己的门店，没有切换入口。
- 侧栏导航在 `staff-nav.tsx` 的 `navItems()` 里。**做好一个页面加一项**，还没做的页面不放进去，避免点进 404。
- 侧栏底部是当前员工、退出登录和语言切换。员工切换语言时会存到账号上（`saveMyLocaleAction`），下次登录沿用；保存失败不拦着切换，只弹一条提示。

**通用状态组件**（M1.7 已落地，样例见 `/dev/tokens`）

| 状态 | 组件 | 用法 |
|---|---|---|
| 页面标题 | `PageHeader`（`@/components/page-header`） | 标题、一句说明、右侧操作 |
| 空状态 | `EmptyState`（`@/components/empty-state`） | 图标、标题、下一步说明、可选按钮。文案要写「接下来做什么」，不要只写「暂无数据」 |
| 加载 | `Skeleton`（`@/components/ui/skeleton`） | 放在 `<Suspense fallback>` 里，形状和真实内容一致，避免加载完跳动 |
| 操作反馈 | `toast.success` / `toast.error`（来自 `sonner`） | 后台（`StaffToaster`）和食客布局都已挂好：有左侧栏的宽度在左下角，手机、竖屏平板和食客页在顶部。右下角是面板的主按钮，不能放 |
| 页面出错 | `(staff)/error.tsx` | 内容区显示「重试」，侧栏仍可用。只显示错误编号，不显示服务端错误详情 |
| 页面不存在 | `NotFoundView`（`@/components/not-found-view`） | `variant="guest"`：食客口吻、回到订座；`variant="staff"`：后台空状态样式、回到工作台。用法见第 32 节 |
| 食客页出错 | `GuestErrorView`（`@/components/error-view`） | `book/error.tsx`、`t/error.tsx` 用，保留页头，大按钮重试，不显示技术细节 |
| 门店状态 | `BranchStatusBadge`（`@/components/branch-status-badge`） | 营业中 / 休息中（按营业时段算）/ 已停业 |

---

## 8. 多语言（i18n）

目标：英文 + 简体中文从第一天起就完整可用；以后加马来语、泰语等小语种时，**不改表结构、不改业务代码**，只加文案文件和翻译内容。

**两类文字，分开处理：**

| | 界面文案（按钮、提示、错误信息） | 业务内容（菜名、描述、分类、选项、区域、税费名） |
|---|---|---|
| 存在哪 | `messages/<locale>.json`，随代码发布 | 数据库 `jsonb`：`{"en": "Chicken Rice", "zh": "海南鸡饭"}` |
| 谁维护 | 开发 | 总部在后台录入，每个语种一个页签，缺译的标「未翻译」徽章 |
| 取值 | next-intl 的 `useTranslations` / `getTranslations` | `localize(text, locale)`：当前语种 → 品牌默认语种 → 第一个有值的语种 |

**当前语种怎么定（M1.2 已落地）：**
- URL 不带语种前缀。桌上的 QR 码、WhatsApp 里的订座链接都是固定地址，不能因语种而变。
- 优先级：`NEXT_LOCALE` cookie（有效期 1 年）→ 浏览器 `Accept-Language` → 默认语种 `en`。不支持的浏览器语言（如法语）回落到 `en`。
- 实现：`src/proxy.ts`（next-intl 中间件，`localePrefix: "never"`）判断语种后，把请求**内部改写**到 `app/[locale]/…`，地址栏不变；`src/i18n/request.ts` 从 `next/root-params` 读语种。因此在 `cacheComponents` 下，每个语种仍能预渲染静态外壳。
- 页面一律放在 `src/app/[locale]/` 下。站内跳转用 `@/i18n/navigation` 导出的 `Link` / `useRouter`，不要用 `next/link`。直接访问 `/zh` 会被 307 重定向到 `/`。
- C 端页头和 B 端侧栏底部都有语言切换；员工的选择存在 `staff_users.locale`，切换时自动保存，登录时据此设置语种。
- 食客订座时的语种记在 `reservations.locale`，WhatsApp 通知用同语种模板。厨房出单列表按设备自己的语种显示。

**加一个新语种的完整步骤**（写进 README）：① `src/i18n/routing.ts` 的 `locales` 加一项；② 复制 `messages/en.json` 为 `messages/<locale>.json` 并翻译；③ 在品牌设置的 `supported_locales` 里开启；④ 总部在后台补菜单翻译。漏译的业务内容会自动回落到默认语种，不会出现空白。

**其他约定：**
- 日期、时间、金额一律用 `Intl` 格式化（next-intl 的 formatter），时区取门店时区，币种 SGD。不手拼字符串。
- 文案里需要拼变量的地方用 ICU 消息格式（复数、性别等），不在代码里字符串拼接。
- 字体：拉丁字符用 Geist，中文回落到系统字体（PingFang SC / Noto Sans SC），不下载中文网络字体。
- 布局不能写死文字宽度：中文更短，马来语、泰语等通常更长。按钮、徽章、表头都按内容自适应。
- 本期不考虑从右到左书写的语种；如果以后要加阿拉伯语，shadcn 有 RTL 开关。
- 自动检查：`src/i18n/messages.test.ts` 保证每个 `messages/*.json` 的键与 `en.json` 完全一致，缺键或多键直接失败。另外 `src/global.d.ts` 让 `t("…")` 的键在编译期就被检查，写错键名 TypeScript 会报错。
- 语种名用 `Intl.DisplayNames` 按该语种自己的写法显示（English / 中文），新增语种不用改切换组件。
- 代码位置：`src/i18n/localized-text.ts`（`LocalizedText` 类型、`localize()`、`missingLocales()`），`src/components/locale-switcher.tsx`（语言切换）。

---

## 9. 数据库与迁移（M1.3 已落地）

**本地环境**
- `pnpm db:up` 启动 `compose.yaml` 里的 Postgres 18（端口 5433，避开本机可能装的 5432）。数据卷首次初始化时会额外建一个测试库 `panda_tably_test`。
- 连接串只放在后端 `.env`（模板见 `.env.example`）：`DATABASE_URL` 指开发库，`TEST_DATABASE_URL` 指测试库。两者都不带 `NEXT_PUBLIC_` 前缀，不会进前端包。
- `pnpm test` 前会自动把测试库迁移到最新（`src/lib/db/test-global-setup.ts`）。测试进程里的 `DATABASE_URL` 被改指向测试库，所以测试**永远不会碰开发库**。因此跑测试需要先 `pnpm db:up`。

**迁移**
- 每个模块只在自己的 `src/modules/<name>/schema.ts` 里声明表；`drizzle.config.ts` 用通配符收集。
- 改完 schema 后执行 `pnpm db:generate` 生成 SQL，人工检查后 `pnpm db:migrate`。迁移文件在 `drizzle/`，进版本库。
- 示例数据：`pnpm db:seed`（可重复执行，生产环境拒绝运行）。每个模块在自己的 `seed.ts` 里管自己的示例数据，经 `index.ts` 导出，`scripts/seed.mts` 只负责按依赖顺序调用。
- 第一条迁移 `0000_enable-btree-gist.sql` 只做一件事：启用 `btree_gist` 扩展，让整数列能参与 GiST 排他约束（订座防撞单的基础）。
- `0001_branches.sql`：品牌设置、门店、营业时段三张表（M1.5）。
- `0002_auth.sql`：员工账号、登录会话、登录失败记录三张表（M1.6）。
- `0003_hq_menu.sql`：菜单分类、菜品、分店菜品设置三张表（M2.1）。
- `0004_branch_tables.sql`：区域、桌台、桌台占用三张表（M2.4）。
- `0005_table_blocks_no_overlap.sql`：手写，给 `table_blocks` 加排他约束（M2.4，见第 16 节）。
- `0006_table_layout.sql`：桌台位置 `pos_x/pos_y`（M2.5）。另外这份迁移里**也带着 `branch_special_dates` 表**（M3.1）：两个任务并行，M2.5 执行 `db:generate` 时我的 schema 已改好，被一并收进去了；内容没问题，只是文件名对不上，不要因此重建。
- `0007_booking_rules_special_dates.sql`：`reservation_rules` 表（M3.1）。
- 要手写 SQL 迁移（扩展、函数、特殊约束）时用 `pnpm db:generate --custom --name <名字>`。

**公共列**（`src/lib/db/columns.ts`，每张业务表都用）
- `...brandScope` → `brand_id integer not null default 1`
- `localizedText("name")` → `jsonb`，TypeScript 类型为 `LocalizedText`
- `...timestamps` → `created_at` / `updated_at`，都是 `timestamptz`，更新时自动刷新 `updated_at`

**当前品牌**：service 的查询一律带 `brand_id = CURRENT_BRAND_ID`（定义在 `src/lib/db/columns.ts`，本期为 1）。将来做多租户时，只需把它换成从登录会话里取。收外部编号的读取（公开订座码、按会话读呼叫、日结按账单 / 会话读）也一样带（M20）；先按品牌锁住父行、再按主键或父行 id 读写子行的地方不重复带。总部账号进别家品牌的门店在 `requireBranchAccess` 里就是 404。

**已验证的前提**（`src/lib/db/db.test.ts`）
- 两个并发事务给同一张桌订重叠时段，恰好一个成功，另一个报 `23P01`。去掉排他约束后这个测试会失败，说明它确实在守护防撞单。
- 时段按半开区间 `[开始, 结束)` 处理：21:00 结束和 21:00 开始不算冲突；不同桌之间互不影响。


---

## 10. 时间与营业时段（M1.5 已落地）

**表示方式**
- 数据库里的「时刻」一律 `timestamptz`（UTC 瞬间）；「营业时间」这类每周重复的本地时间用 `time`，配合门店的 `timezone` 字段换算。
- 营业日按门店本地日历日（`"YYYY-MM-DD"`）计算，星期用 ISO（1=周一 … 7=周日）。
- 时区换算在 `src/lib/time.ts`，只用浏览器和 Node 自带的 `Intl`，不引日期库。新加坡没有夏令时，但换算按通用规则写，测试里用纽约验证了夏令时切换前后都正确。

**跨午夜规则**（`src/modules/branches/hours.ts`）
- `closes_at ≤ opens_at` 表示跨午夜：周五 18:00–02:00 = 周五 18:00 到周六 02:00。
- 跨午夜时段整段归属开始那天的营业日。查「周五」能拿到这一整段；查「周六」不会重复出现它。
- 区间是半开的 `[开始, 结束)`：02:00 整已打烊，17:30 整已开门。
- 周日晚上跨到周一凌晨也能正确判断「是否营业中」。
- 保存营业时段时校验：格式只到分钟、星期 1–7、开门 ≠ 关门、同一周内任何两段不能重叠（含跨午夜和周日跨周一）。不通过抛 `ZodError`，API 层转 400；数据库层另有 check 约束兜底。

**branches 模块对外接口**（`@/modules/branches`）：`getBrandSettings`、`listBranches`、`getBranch`、`createBranch`（M1.6 加，入参用 `createBranchSchema` 校验）、`updateBranch` / `setBranchActive` / `SlugTakenError` / 表单辅助 `branchInputFromForm`、`branchFormError`（M1.8）、`findOverlap`（M1.8，编辑器和服务端共用的重叠判断）、`getActiveBranchBySlug`、`getWeeklyHours`、`replaceWeeklyHours`、`getOpenIntervals`、`isBranchOpenAt`，以及纯函数 `openIntervalsOn`、`isOpenAt`、`weeklyHoursSchema` 和种子函数 `seedBranches`。

**特殊日期（M3.1 已落地）**
- 表 `branch_special_dates`（`branch_id` + 门店本地日期 `date` 唯一）：`periods` 为空数组 = 全天休息，否则是 `[{opensAt, closesAt}]`（最多 4 段，不重叠，`closesAt ≤ opensAt` 表示营业到次日）；`note` 是给员工看的备注（≤ 80 字）。
- **整天替换**：当天有特殊日期，就完全不用那个星期的每周时段。`getOpenIntervals(branch, date)` 已经把特殊日期解析进去，调用方（可订时段、`isBranchOpenAt`）不用关心；纯函数是 `resolveOpenIntervals(weekly, special, date, tz)`。
- **归属规则和每周时段一致**：跨午夜的特殊时段归开始那天；前一天延续到今天凌晨的营业属于前一天，**不会被今天的特殊日期掐断**（周五营业到 02:00、周六设休息，周六 01:00 仍在营业；周五设休息，则周五晚根本不开）。`isBranchOpenAt` 因此改为查「当天 + 前一天」两个营业日的区间。
- 日期永远是门店本地日历日（`date` 类型，没有时区），换算成瞬间时用门店时区。「今天」也按门店本地算：`replaceSpecialDates` 只整批替换今天及以后的日期，更早的历史保留；早于今天、重复、不存在的日期（2 月 30 日）、时段重叠都拒绝（`ZodError`）。
- branches 对外接口新增：`listSpecialDates(branchId, {from?})`、`replaceSpecialDates(branchId, entries, now?)`、`specialDatesSchema`、类型 `SpecialDate` / `DayPeriod`。`getOpenIntervals` 对格式不对的日期返回 `[]`。

**尚未覆盖**：特殊日期不做「每年重复」（例如每年春节），也没有批量导入公共假期；两个相邻营业日的区间（今天的特殊时段与昨晚延续过来的营业）重叠时不合并、也不报错，可订时段按各自区间分别算，起点会去重。

---

## 11. 员工登录与权限（M1.6 已落地）

**账号与密码**
- 只有员工有账号，食客不注册。邮箱存小写，品牌内唯一。
- 密码用 Node 自带的 scrypt 哈希（N=2¹⁷, r=8, p=1），每个密码随机盐。存储格式自带参数：`scrypt$17$8$1$<盐>$<哈希>`，以后调高参数时旧密码仍能校验。
- 密码规则只限长度（10–128 位），不强制大小写或符号组合（NIST 800-63B 的建议）。
- 开发测试账号由 `pnpm db:seed` 创建，邮箱和密码写在 `src/modules/auth/seed.ts`。生产环境 seed 脚本拒绝运行。

**登录与会话**
- 登录成功后生成 32 字节随机 token，放进 `pt_session` cookie。cookie 属性：httpOnly、SameSite=Lax、生产环境 Secure。数据库只存 token 的 SHA-256，数据库泄露也拿不到可用的 token。
- 有效期 7 天，滑动续期：剩余不足一半时，访问后台页面或员工接口（包括看板和厨房的轮询）会延长回 7 天，数据库和 cookie 一起续（页面由 `proxy.ts` 写，`/api` 和 server action 由 `getCurrentStaff` 写，M9.1 / M14）。
- 登出删除会话。停用账号立刻删掉该员工的所有会话。建会话时在事务里锁住员工行，复核密码哈希没变、账号仍启用：密码校验到一半被重置或停用的登录，按 `invalid_credentials` 返回（M11）。
- 登录失败不区分「没这个邮箱」「密码错」「账号已停用」。邮箱不存在时也跑一次完整哈希，响应时间一致，防止探测账号。
- 限流（D43，15 分钟内任一条达到就暂停登录）：同一邮箱在同一 IP 失败 5 次；同一 IP 跨邮箱失败 20 次（取不到 IP 时不算这条）；同一邮箱跨所有来源失败 30 次（兜底，挡换 IP 猜密码）。登录成功只清这个邮箱在这个 IP 的失败记录。剩余风险：和员工用同一个出口 IP（店内 Wi-Fi）的人，输错 5 次仍能锁住该员工在店里的登录；换 6 个以上 IP 仍能把一个账号锁 15 分钟。
  - 已知限制：IP 取自 `x-forwarded-for` 最后一段（M8.5 起，见 §53），部署在可信反向代理之后才可靠。
- 登录后界面切到该员工自己的语种（`staff_users.locale`）。
- 登录后跳回 `?next=` 指定的地址，但只限站内路径，且该员工必须有权限，否则去自己的工作台。这样可以防开放重定向。判断的是解析之后的路径：`/..//别的域名` 开头像站内路径，解析完以 `//` 开头，一样拒绝（M11）。

**权限规则**（`src/modules/auth/policy.ts`，纯函数）

| 路径 | 未登录 | 总部管理员 | 分店经理 / 员工 |
|---|---|---|---|
| `/hq/**` | 跳登录页 | 放行 | 403 |
| `/branch/<自己门店>/settings/**` | 跳登录页 | 放行 | 经理放行，员工 403（M1.8） |
| `/branch/<自己门店>/**`（其余） | 跳登录页 | 放行 | 放行 |
| `/branch/<别的门店>/**` | 跳登录页 | 放行 | 403 |
| `/login` | 显示登录页 | 回工作台 | 回工作台 |
| 其他（C 端） | 不查会话 | — | — |

- 角色等级：总部管理员 > 分店经理 > 分店员工。`/branch/<id>/settings/**` 和 `/branch/<id>/closing/**` 在路由层就拦掉分店员工（`auth/policy.ts`）；其他页面里的经理功能用 `requireRole("branch_manager")` 限制。

**两道防线**
1. `src/proxy.ts` 在渲染前按路径判断，所以返回的是真实状态码：未登录 307 到登录页，越权 403。
   - server action 的 POST（带 `next-action` 头）不拦（M14）：307 / 改写会把它送到没有这个 action 的页面，浏览器只拿到 409。由第二道防线处理；未登录时 `requireStaff()` 按 Referer 带上 `?next=`，登录后回到原页。
   - 403 的实现：把请求改写到 `/[locale]/forbidden`，该页直接调用 `forbidden()`，构建时预渲染成 403 页面。
   - 为什么不在 rewrite 时传 `status: 403`：Next 会丢掉这个状态码，状态码只取决于改写目标。已在生产构建上验证。
2. 页面和 server action 自己再查一次：`requireStaff()`、`requireRole()`、`requireBranchAccess()`（来自 `@/modules/auth`），越权时调用 `forbidden()`。server action 可以从任何页面被调用，所以**每个读写业务数据的 action 都必须先调这些函数**，不能只依赖 proxy。
   - 注意：开启 `cacheComponents` 后，读 cookie 的组件要放在 `<Suspense>` 里。这一层触发 `forbidden()` 时页面已经开始输出，状态码是 200，但界面仍是无权限提示。真实的 403 由第一道防线给出。

**auth 模块对外接口**
- 逻辑出口（`@/modules/auth`）：
  - 会话：`getCurrentStaff`、`requireStaff`、`requireRole`、`requireBranchAccess`、`validateSession`、`SESSION_COOKIE`、`sessionCookieOptions`、`purgeExpiredSessions`
  - 登录：`loginAction`、`logoutAction`
  - 权限：`decidePath`、`canAccessBranch`、`hasRole`、`landingPath`、`safeNextPath`
  - 账号：`createStaff`、`createStaffSchema`、`setStaffActive`、`setStaffLocale`、`saveMyLocaleAction`（M1.7）
  - 类型与常量：`STAFF_ROLES` 和相关类型
  - 示例数据：`seedStaff`
- 界面出口（`@/modules/auth/components`）：`LoginForm`、`ForbiddenNotice`。

**尚未覆盖**
- 员工管理界面（总部建号、停用、重置密码）已在 M6.2 做完，见 §37。
- 登录时只顺手清理旧的失败记录。过期会话再被用到时会当场删掉，没人再用的由通知 worker 启动时和每小时调 `purgeExpiredSessions` 删掉（M10.1）。不跑 worker 的部署会一直留着，校验时不认，没有安全问题。

---

## 12. 门店与营业时段设置（M1.8 已落地）

**页面**
- `/hq/branches/new`、`/hq/branches/<id>`：总部新增 / 编辑门店。字段：订座链接名（slug，创建后固定不变，避免食客收藏的链接失效）、每个语种的名称和地址（默认语种必填，其余选填）、电话（选填）、时区（取运行环境支持的 IANA 时区列表）。编辑页另有停业 / 恢复营业，停业要二次确认，还有没到的预订时先列出名单（D40，见 §57）。
- `/branch/<id>/settings/hours`：分店经理和总部编辑每周营业时段。一天最多 4 段；跨午夜时提示「营业到次日 x:xx」；重叠（含周日跨到周一）、开门等于关门、没填完都当场标红并禁用保存；可把某天复制到每一天。有预订会落到营业时间外时，先列出名单再保存（D40）。新建门店后先进开店清单，从那里过来。

- `/branch/<id>/settings/special-dates`（M3.1）：特殊日期编辑器。只列今天（门店本地）及以后；每个日期选「全天休息」或「改时段」（沿用每周时段的时间输入），显示星期和那天平时的营业时间作对照；校验与服务端同一套（不早于今天、不重复、时段不重叠）。有预订会落到营业时间外时，先列出名单再保存（D40）。保存是整批替换，成功后页面数据刷新，编辑器靠 `key` 重新挂载。
- `/branch/<id>/settings/booking-rules`（M3.1）：订座规则表单，见第 18 节。
- 两个页面同样只给分店经理及以上（proxy 的 `/settings` 前缀规则覆盖，页面和 server action 内再各查一次）。

**分层**
- 跨模块编排的 server action 放在 app 层（`app/[locale]/(staff)/hq/branches/actions.ts`、`.../settings/hours/actions.ts`），每个 action 自己先查权限（`requireRole` / `requireBranchAccess`）。
- 门店名和停业状态也显示在侧栏，改门店的 action 结束时 `revalidatePath("/", "layout")`，让后台布局重新渲染。
- 校验以服务端 zod 为准；客户端只做即时提示。重名 slug 靠数据库唯一约束兜底，`src/lib/db/errors.ts` 的 `isUniqueViolation` 识别后转成 `SlugTakenError`，停业门店的 slug 也不能复用。
- 界面出口（`@/modules/branches/components`）：`BranchForm`、`BranchActiveToggle`、`HoursEditor`。

**尚未覆盖**：删除门店（只做停业）；特殊日期见第 10 节。

---

## 13. 品牌菜单与分店设置（M2.1 已落地）

**数据规则**
- 总部维护一份品牌菜单：分类 → 菜品。名称和描述是多语言内容，至少要有一个语种。
- 价格一律整数「分」，上限 $100,000，挡住多打几个 0 的手误。图片只收 https 地址。
- 菜品不物理删除，只归档（`is_active=false`）：购物车和历史订单还引用它。分类只能在完全没有菜品（包括已归档的）时删除，由数据库的 `ON DELETE RESTRICT` 保证。
- 分店设置按需建行：没有行就是「上架、未估清、按总部价」。总部新增菜品后各分店自动可售，不用给每家店补数据。
- 分店改设置传的是目标值（`{ soldOut: true }`），不是「切换」，所以重复点击或网络重试不会把状态翻回去。只改传入的字段，其他设置保留。

**选项组**（`src/modules/hq-menu/options.ts`）
- 例如「辣度：必选 1 个」「加料：最多 2 个」。每组有 `minSelect` / `maxSelect`，每个选项有加价（≥0 分）。
- 存在 `menu_items.option_groups`（jsonb），不单独建表：选项总是跟菜品一起编辑、一起读，下单时另存快照。
- 选项和选项组的 id 由服务端生成，之后保持不变。界面编辑时要把 id 原样传回，这样已加入购物车的选择在总部改名、改价后仍然有效。
- `priceSelection(groups, selected)` 校验食客的选择（必选、上限、重复、选项不属于该组）并算出加价合计。M4.3 下单时服务端用它再算一次，不信任客户端的价格。

**读取**
- 总部菜单库：`listItems()`，按分类顺序再按分类内顺序排列。
- 分店菜单：`getBranchMenu(branchId)` 返回带 `enabled` / `soldOut` / `effectivePriceCents` 的分类树。
  - 分店后台（默认）：包含本店下架的菜，方便重新上架。
  - 食客端（`forGuests: true`）：去掉下架的菜和因此变空的分类。估清的菜保留，由界面标灰。
  - 已归档的菜品两边都不出现。

**hq-menu 模块对外接口**（`@/modules/hq-menu`）
- 分类：`listCategories`、`createCategory`、`updateCategory`、`deleteCategory`、`reorderCategories`
- 菜品：`listItems`、`getItem`、`createItem`、`updateItem`、`setItemActive`、`reorderItems`
- 分店：`setBranchItem`、`getBranchMenu`
- 校验：`categoryInput`、`itemInput`、`branchItemPatch`、`optionGroupsInput`、`priceSelection`
- 错误类型：`CategoryNotEmptyError`、`CategoryNotFoundError`、`MenuItemNotFoundError`
- 示例数据：`seedMenu`（菜单为空时才建，之后不覆盖总部的改动）

**尚未覆盖**
- 估清不会自动恢复，要店员第二天手动打开。如果常有人忘，可以改成「估清到某个营业日」。
- 没有单个选项的估清，比如加料卖完了。
- 没有分时段菜单，比如午市套餐。

---

## 14. 总部菜单后台（M2.2 已落地）

**页面**（都只给总部管理员，路由规则沿用 `/hq/**`）
- `/hq/menu`：按分类列出菜品，每道菜显示缩略图、价格、选项组数、「已归档」和「缺某语种」徽章。
  - 分类：新建、改名、上移下移、删除。有菜品（包括已归档的）的分类点删除只会显示说明，不会删。
  - 菜品：上移下移，点整行进入编辑。排序先在界面上生效，保存失败会自动回到原顺序（`useOptimistic`）。
  - 用菜单按钮排序，没有用拖拽：平板和手机上点按更可靠，读屏软件也能用。
- `/hq/menu/items/new?category=<id>`：新建菜品，从某个分类的「加菜品」进来时预选该分类。没有分类时提示先建分类。
- `/hq/menu/items/<id>`：编辑菜品，以及归档和恢复。归档需要再点一次确认。

**编辑器**
- 名称、描述、选项组名、选项名这些文字字段按语种页签编辑，页签上的数字是该语种还缺几处翻译。缺译的判定见 `src/modules/hq-menu/translations.ts`：别的语种有内容、这个语种为空才算，大家都空不算。
- 价格在浏览器里由 `src/lib/money.ts` 换成整数「分」；格式不对时当场标红，不发请求。服务端再按 `itemInput` 完整校验一遍，出错时返回字段路径（如 `optionGroups.0.options.1.name`），编辑器据此在对应字段下显示错误。
- 编辑器只能在保存成功后离开页面。保存成功后整个表单重新挂载；原因是 Next 会保留离开过的页面和它的状态，不这样做的话，再次进入会看到旧草稿或旧报错。同样原因，编辑页发现服务器上的菜变了、而表单里没有未保存的改动时，也重新挂载（不用数据做 key，否则归档后的刷新会丢掉正在填的内容）。新建页的编辑器以预选分类为 key。
- 两个人编辑同一道菜：保存时带上打开时的内容版本（编辑器会改的那些列现算 md5，`getItem` 给出），一条带条件的 `UPDATE` 判断，别人改过就拒绝。已填的内容留在屏幕上，提示条上可以「载入最新内容」。归档、排序、分店估清不算改动（M11）。
- 图片可以上传（§43）或填 https 链接，用普通 `<img>` 显示，不走 `next/image`：链接可能来自任意域名。图片打不开时显示占位图标。

**公共组件**：`src/components/form-section.tsx`（设置页的分节和字段）从门店表单抽出来，门店表单和菜品编辑器共用。语种名的显示统一用 `languageName()`（在 `src/i18n/localized-text.ts`）。

**尚未覆盖**
- 菜品不能直接拖到别的分类，要在编辑器里改分类。


---

## 15. 分店菜单（M2.3 已落地）

**页面**：`/branch/<id>/menu`（侧栏「菜单」）。分店员工、分店经理、总部管理员都能进本店（别的门店仍是 403，规则沿用 `/branch/**`）。
- 按分类列出总部菜单里的所有未归档菜品，每行一个「售罄」开关；分店经理及以上多一个「上架」开关。
- 顶部有「全部 / 已售罄 / 已下架」筛选（带数量）和搜索框；店员视角下没有下架菜品时不显示「已下架」筛选。搜索会匹配所有语种的菜名：店员在中文界面里也能用英文菜名找到菜。
- 下架的菜整行变灰；店员看不到「上架」开关，只看到「已下架」徽章。有本店价的菜显示「本店价」标记。
- 手机宽度（375px）下每行的开关换到第二行，中英文都没有横向滚动。

**权限**（两道防线，规则见第 11 节）
- 估清是现场操作：本店所有员工可做。`setSoldOutAction` 先 `requireBranchAccess(branchId)`。
- 上下架改的是本店菜单：`setOnMenuAction` 在 `requireBranchAccess` 之外再 `requireRole("branch_manager")`。
- 员工页面上没有这个开关，但 action 本身仍然会被绑定到页面（服务器动作 id 在页面源码里能看到），所以限制必须在 action 里，不能只靠界面隐藏。M2.3 走查时用改写 action id 的方式从员工页面调用了 `setOnMenuAction`，服务端返回 403、数据库不变，界面回滚并提示失败。

**开关的行为**（`src/modules/hq-menu/components/branch-menu-board.tsx`）
- `useOptimistic` + `useTransition`：点了立刻翻转；action 返回失败或抛异常（断网、403）都会自动退回原状态并弹出「没能更新 xx，请重试」。
- 请求进行时该行开关禁用，避免连点；action 传的是目标值而不是「切换」（见第 13 节），重试也不会翻回去。
- 保存成功后 action 调用 `refresh()`，服务端重新读取最新数据，所以别的平板上的改动在本机刷新后可见。
- 开关用的是新增的 `src/components/ui/switch.tsx`（原生 `button` + `role="switch"`，点击区域 44px 高；颜色全部来自 design tokens，`tone="warning"` 给售罄用）。

**分层**：server action 放在 app 层（`menu/actions.ts`），转调 hq-menu 的 `setBranchItem`；界面出口新增 `BranchMenuBoard`。没有新表、没有新迁移。

**尚未覆盖（有意不做）**
- 分店改价（`price_override_cents`）界面：库里支持，目前只能经种子数据或 SQL 设置。需要时再做，不提前建。
- 批量「全部恢复供应」：现在估清要逐个点回来，量大时再加。
- 其他平板不会实时看到本机的改动，要刷新页面；实时同步在桌态看板（M2.6）一起用轮询做。
- **估清必须在购物车提交时再校验一次**（M4.3）：食客端只是把估清的菜标灰，不能依赖客户端状态；服务端提交时要对每一行重新查 `sold_out` 和 `enabled`（见第 1 节第 4 项）。

---

## 16. 桌台与占用（M2.4 已落地）

**表**（`src/modules/branch-tables/schema.ts`）
- `dining_areas`（区域）→ `dining_tables`（桌台）→ `table_blocks`（占用）。都带 `brand_id`；区域和桌台挂在门店下。
- 桌台和区域用**复合外键** `(area_id, branch_id)`：数据库保证桌台和它的区域属于同一家门店，绕过 service 直接写库也不能把桌台挂到别店的区域下。
- 桌台只归档不删除（预订、会话、账单还引用它）。桌号在「在用」的桌台里唯一（部分唯一索引），归档后桌号可以给新桌；恢复旧桌时若桌号已被占用，报 `TableCodeTakenError`。区域有桌台（含已归档的）时不能删。
- 容量：1 ≤ 最少 ≤ 最多 ≤ 100，zod 和数据库 check 各校验一次。

**QR token**
- `generateQrToken()`：16 字节随机数的 base64url（22 个字符），不含桌号、门店等信息，不可猜。`dining_tables.qr_token` 有唯一索引。
- 改桌号、换区域不改 token（贴在桌上的码继续有效）；`regenerateQrToken` 用于码被外传或贴错桌，旧码立即失效。
- `getTableByToken(token)`：食客扫码入口，归档的桌台找不到；过长的 token 直接返回空，不查库。**只凭 token 能找到桌台，不等于能下单**：下单还要有开着的桌台会话（M4.2），食客端要再校验门店是否营业。

**防撞单**
- `table_blocks.during` 是 `tstzrange`，半开区间 `[开始, 结束)`；check 约束只接受有限、非空、左闭右开的区间。
- 迁移 0005：`EXCLUDE USING gist (table_id WITH =, during WITH &&) WHERE (active)`。同一张桌上，active 的占用不能重叠；首尾相接（21:00 结束、21:00 开始）不算重叠；释放的占用（`active=false`）不参与判断，历史保留。
- `createBlock` 不「先查后写」：直接插入，撞约束（`23P01`；同时抢占造成的死锁 `40P01` 也算）转成 `TableSlotTakenError`。两个请求同时抢一个时段，恰好一个成功。
- 事务组合：预订引擎要把占桌和写预订放进同一个事务时，把外层事务传给 `createBlock(input, tx)`。占用在保存点里执行，撞约束只回滚这一次，外层事务还能继续，马上换下一张桌重试（M3.2 用）。
- 归档与占用的并发（D10 的会话检查也在这把锁里做，见 §31）：`createBlock` 对桌台行加 `FOR NO KEY UPDATE` 锁并确认在用（原来是共享锁，改动原因见第 26 节；同一张桌上的占用因此排队）；`setTableActive(false)` 先加排他锁再检查有没有没结束的占用。所以「归档进行中又来了一个预订」不会漏过去：预订会等归档提交，然后发现桌台已归档，报 `TableNotFoundError`。
- 一次占用最长 24 小时（`MAX_BLOCK_MS`，zod 校验），挡住手误和恶意的超长占座。用餐中的桌延长到超过它时单独报错，见 §31 D9。

**测试里验证过的并发场景**（`service.test.ts`）：10 个请求同时抢同一张桌（时间各不相同但互相重叠），恰好 1 个成功、9 个 `TableSlotTakenError`；两个原始事务抢同一时段，后到的会**等**先到的事务结束——先到的提交则后到的得 `23P01`，先到的回滚则后到的成功；归档事务进行中的预订请求被拒绝。

**branch-tables 模块对外接口**（`@/modules/branch-tables`）
- 区域：`listAreas`、`createArea`、`updateArea`、`deleteArea`
- 桌台：`listTables`、`getTable`、`createTable`、`updateTable`、`setTableActive`、`regenerateQrToken`、`getTableByToken`、`generateQrToken`
- 占用：`createBlock`、`releaseBlock`、`listBlocks`、`getBlock`、`getActiveBlockByRef`（M3.5 加）
- 校验：`areaInput`、`tableInput`、`blockInput`
- 错误类型：`AreaNotFoundError`、`AreaNotEmptyError`、`TableNotFoundError`、`TableCodeTakenError`、`TableHasUpcomingBlocksError`、`TableSlotTakenError`
- 示例数据：`seedTables`（门店还没有任何区域时才建：牛车水 7 张桌、丹戎巴葛 5 张桌，之后不覆盖店里的改动）
- 所有写操作都带 `branchId` 并按它限定范围：别家门店的 id 改不动、删不掉。调用方（页面和 server action）仍要先查分店权限。

**改小容量**（D45，M11）：最多人数改小时，这张桌上还有没结束、人数超过新容量的预订（含已入座的，超时了也算）就不保存，提示个数和最早时间，请先到订座管理换桌。`updateTable` 在锁住桌台行后调 `beforeShrink` 钩子，预订那一侧由 reservation 的 `updateTableGuarded` 检查，抛 `TableTooSmallError`；容量不变或变大不查，散客会话不查。订座、改约、换桌占桌时在桌台行锁下再核一次容量（`createBlock` 的 `minCapacity`），改人数留在原桌时用 `lockTable` 核，挑桌之后才改小也不会占到坐不下的桌。

**两人改同一张桌**（M17）：编辑面板连同打开时看到的值（`opened`）一起提交，`updateTable` 在行锁下只写改过的字段，合起来的结果再过一次 `tableInput` 校验。两边改同一个字段以后保存的为准。面板开着时桌子被别人归档了，保存抛 `TableArchivedError`，什么都不写并提示（M18）。

**审查后的并发补丁**（M19）：改订座资料先拿手机号咨询锁（锁最终落库的号码），和匿名化、新订座同一顺序；提前入座先锁桌台行再查空档里的占用；`setTableActive` 锁到桌台行后发现区域已变就整个事务重来（归档桌不接受修改，要碰上得是别处先恢复、换区、又归档，属于服务层防护）。提前入座的占用从 M21 起从入座时刻算起（见下）。

**负责人定下的规则**（M17）：停业门店不接候位、员工代订，也不能改订座时间；散客开台和换桌超过座位数只提醒、不拦（候位入座仍不能选坐不下的桌）；经理免单关台后、清台之前，别的平板仍能补收款，这笔算营业额、不再算免单。

**尚未覆盖**
- 可用桌台查询（按人数、时段找空桌）：M3.1 / M3.2 用 `listTables` + `listBlocks` 在内存里算或补一条查询。
- 区域排序：创建时排在最后，暂无调整顺序的接口（M2.5 没做，见第 19 节）。
- 拼桌（同一预订占多张桌）：数据模型支持（一个预订写多条 block），自动分配本期只做单桌。

## 17. 账单税费计算（M4.1 已落地，纯函数）

代码在 `src/modules/billing/tax.ts`，从 `@/modules/billing` 导出。`tax_rules` 表、默认规则和编辑页见第 28 节。

### 设计决定

- **纯函数 + TS 类型，不碰数据库**：类型 `TaxRule = { name, rateBp, cascading }` 与 `tax_rules` 表的列一一对应（`seq` 由数组顺序承担，`branch_id` / `order_type` 是查询条件）。
- **`name` 是纯字符串，没做多语言**：税费名（Service Charge / GST）是法定名称，各语种界面通常沿用。若以后要本地化，把 `name` 换成 `LocalizedText` 即可；计算函数不依赖它。
- **zod 校验只管后台保存规则**：`taxRuleInput` / `taxRulesInput`（费率整数 0～10000、名字 1～60 字、最多 10 条）。费率输入框的「9」→「900bp」转换放在 UI 层（M4.6 或规则编辑界面），不在本模块。
- **half-up 实现**：`Math.floor((cents * bp + 5000) / 10000)`，输入保证非负，所以等价于四舍五入。
- **模块边界**：对外出口只有 `src/modules/billing/index.ts`。ESLint 配置按目录动态读取模块名，新模块无需改配置。

### 公开接口

```ts
type OrderType = "dine_in" | "takeaway"; // + ORDER_TYPES 常量
type TaxRule = { name: string; rateBp: number; cascading: boolean };
type BillCharge = { name: string; rateBp: number; baseCents: number; amountCents: number };
type BillTotals = { subtotalCents: number; charges: BillCharge[]; totalCents: number };
function calculateBill(subtotalCents: number, rules: readonly TaxRule[]): BillTotals;
const taxRuleInput, taxRulesInput; // zod
const MAX_SUBTOTAL_CENTS, MAX_RULES, MAX_RATE_BP;
```

菜品金额超过 `MAX_SUBTOTAL_CENTS` 时，打开账单和收款返回业务错误 `tooLarge`；经理仍可不收款关台，核销记录的含费用合计留空（M29）。

### 后续要处理

- 折扣功能若以后加入，需约定「折后小计再算税费」，本模块签名无需改动。

## 18. 订座规则与可订时段（M3.1 已落地）

代码在 `src/modules/reservation/`，从 `@/modules/reservation` 导出。纯函数 `availability.ts`（`getAvailableSlots`）+ 规则 `rules.ts` / `schema.ts` + service `service.ts`。

### 订座规则 `reservation_rules`

每家门店一行（主键就是 `branch_id`，带 `brand_id`）；**没有这一行 = 代码里的默认值**，所以新门店不用初始化。字段、范围（数据库 check 与 zod 同一组数字，测试核对一致）和默认值：

| 字段 | 含义 | 范围 | 默认 |
|---|---|---|---|
| `slot_minutes` | 可订时间间隔 | 5–240 | 30 |
| `duration_minutes` | 用餐时长（占桌长度） | 15–480 | 90 |
| `turnover_minutes` | 清台缓冲（占桌，不计入「打烊前吃完」） | 0–120 | 10（D1，原来是 0） |
| `min_lead_minutes` | 最短提前量 | 0–10080（7 天） | 60 |
| `max_days_ahead` | 最多提前几天（0 = 只能订今天） | 0–365 | 30 |
| `min_party` / `max_party` | 在线可订人数范围，`max ≥ min` | 1–100 | 1 / 10 |

接口：`getBookingRules(branchId)`（缺行回落默认值）、`updateBookingRules(branchId, input)`（整组 upsert，zod 校验，不合法抛 `ZodError`）、`bookingRulesSchema`、`DEFAULT_BOOKING_RULES`、`RULE_LIMITS`。规则只影响之后的新预订，已有预订和已写入的 `table_blocks` 不会被改动。

### 把真实数据接上：`getBranchAvailability(branchId, date, partySize, now = new Date())`

返回升序的可订起点 `Date[]`（UTC 瞬间）。步骤：
1. `getBranch`：门店不存在或已停业返回 `[]`；`date` 不是真实日期返回 `[]`（不会因为 `"2026-02-30"` 抛数据库错误）。
2. 并行取：`getBookingRules`、`getOpenIntervals`（每周时段 + 特殊日期，已解析成 UTC 区间）、`listTables`（只含在用桌台，容量取 `capacityMax`）。没有营业区间或没有桌台直接返回 `[]`。
3. 占用：`listBlocks(branchId, {start: 最早开门, end: 最晚打烊 + 清台缓冲})`，按**时间范围相交**查（`tstzrange &&`），不是按日期等值查。所以前一晚跨午夜延续到窗口里的占用（周五 23:30 开的 walk-in 占到周六 01:00）会计入；窗口之后才开始的占用无关，不取。
4. 全部交给纯函数 `getAvailableSlots`。

跨模块只用了 `@/modules/branches`（`getBranch`、`getOpenIntervals`）和 `@/modules/branch-tables`（`listTables`、`listBlocks`），branch-tables 没有为此新增任何接口。它是**读时快照**，不防撞单；真正占桌在 M3.2（`createBlock` + 排他约束，占桌长度也要用 `duration + turnover`，两边才对称）。

### 默认假设（老板可改，没拍板前按这些来）

| # | 假设 |
|---|---|
| A1 | 时段起点以**每个营业区间的开门时刻**为锚、每 `slotMinutes` 一格（11:30 开门步长 30 → 11:30、12:00…；17:45 开门 → 17:45、18:15…），不是整点网格 |
| A2 | 必须在打烊前吃完（`起点 + 用餐时长 ≤ 打烊`），没有「最后入座」例外 |
| A3 | 桌台容量取 `capacity_max`；`capacity_min` 暂不参与，4 人座桌来 1 个人也允许 |
| A4 | `maxDaysAhead = 0` 表示只能订门店本地的今天；比昨天更早的 `date` 直接返回空。昨天要算：跨午夜的营业过了 0 点还没打烊，已过去的起点由提前量过滤掉 |
| A5 | 提前量按「起点 ≥ now + minLeadMinutes」，刚好等于也可订 |
| A6 | 所有桌台独立可订，不拼桌、不分区域 |
| A7 | 用餐时长固定，不按人数分档 |
| A8 | 返回 `Date[]`（仅起点），不返回桌号，避免展示层与 M3.2 的选桌产生竞态依赖 |
| A9 | **规则默认值**：30 分钟一格、用餐 90 分钟、清台缓冲 10 分钟（D1，原先是不留缓冲）、至少提前 60 分钟、最多提前 30 天、1–10 人（见上表） |
| A10 | **规则按门店各存一份**，没有品牌级默认规则层；品牌想统一调整要逐店改（门店少，先不做继承） |
| A11 | **特殊日期整天替换**当天的每周时段，不支持「只改午市、保留晚市」这种局部覆盖（要保留就在特殊日期里把晚市再填一遍） |
| A12 | 前一天跨午夜延续的营业，不受次日特殊日期影响（见第 10 节） |
| A13 | 空行、休息日、没桌子、没有够坐的桌都只返回 `[]`，不区分原因；食客页要提示「休息」还是「订满了」时，M3.4 再让 service 返回原因 |

### 待拍板

1. 是否允许「最后入座」晚于 `打烊 − 用餐时长`？如要，加 `lastSeatingBeforeCloseMinutes` 字段即可（改一行判断）。
2. 用餐时长是否按人数分档（如 6 人以上 120 分钟）？
3. ~~默认值（A9）是否合适，尤其清台缓冲是否真的取 0。~~ 老板拍板（D1）：缓冲默认 10 分钟，其余保持。
4. 规则是否需要品牌级默认 + 门店覆盖（A10）；特殊日期是否需要「每年重复」「批量导入公共假期」。
5. 一家门店同一天的订座，是否要限制每个手机号的预订数：M3.2 已按假设实现（每号每店每天 2 个，全品牌未开始的最多 6 个），数字见第 21 节，等老板确认。

### 后续要处理

- ~~M3.2：创建预订时占桌长度用 `duration + turnover`；写 block 时重新按同一套规则校验~~ 已做，见第 21 节（`loadBookingContext` 与 `getBranchAvailability` 共用同一份规则数据）。
- 区间合并：今天的特殊时段与昨晚延续过来的营业重叠时，目前按各自区间分别算（起点去重），实际影响很小；真需要再在 `getOpenIntervals` 里合并。

---

## 19. 桌台布局设置（M2.5 已落地）

**页面**（都只给分店经理及以上；路径在 `/branch/<id>/settings/**` 下，沿用 proxy 里「设置类页面分店员工 403」的规则，不需要改 `policy.ts`）
- `/branch/<id>/settings/tables`（侧栏「桌台」）：区域页签 + 区域平面图 + 右侧面板。
  - 区域：新建（每个启用语种一个名称框，默认语种必填）、改名、删除。区域下还有桌台（含已归档的）时删除只显示说明，不会删（服务端对应 `AreaNotEmptyError`）。
  - 桌台：「添加桌台」打开右侧面板填桌号、区域、最少 / 最多人数；点选平面图上的桌子进入编辑。保存后面板整个重新挂载（key 包含全部可编辑字段和二维码 token）。桌号重复、人数不合法在字段下提示；服务端再校验一遍。
  - 归档：二次确认；桌台还有没结束的预订或用餐时服务端拒绝（`TableHasUpcomingBlocksError`），**有活会话（用餐中或待清台）也拒绝**（`TableHasLiveSessionError`，D10，见 §31），界面弹出说明。已归档的桌台收在「已归档的桌台」折叠区里，可恢复；归档期间任何修改都被服务端拒绝（`TableArchivedError`，M20）。编辑面板开着时别处改了这张桌，没动过的格子跟上新值，填到一半的内容和报错留着；侧边面板关闭动画期间里面的按钮不接点击（M20）。
  - 窄屏（< 1280px）上右侧面板排在平面图下面，选中桌子后自动滚进视野；≥ 1280px 并排。375px 下页面本身没有横向滚动，平面图在自己的容器里横向滚动。
- `/branch/<id>/settings/tables/qr`：二维码打印页。每张在用的桌一张卡片（门店名、二维码、桌号、每个语种一行「扫码点单」）；`?table=<id>` 只打印一张。浏览器打印时侧栏、顶栏、按钮自动隐藏（`print:hidden`，staff-nav 和后台布局上各加了几个类名）。

**平面图与摆位**（`src/modules/branch-tables/layout.ts` 纯函数 + 单测）
- 每个区域一张图：20 × 12 个格子（每格 32px，640 × 384），一张桌占 2 × 2 格，`dining_tables.pos_x / pos_y` 存左上角格子坐标。不画桌子形状和大小，要的话以后加字段。
- 规则：整张桌必须在图内、不能压住同区域的另一张在用的桌；边挨边可以。服务端（`moveTable`）和界面拖拽用的是同一组函数（`inBounds` / `collides` / `isFree` / `findFreeSpot`）。
- 数据库约束 `dining_tables_pos_valid`：x、y 要么都空要么都有，且在 0–18 / 0–10 内。不重叠由 service 保证，没有做成数据库约束（占位是 2×2 的二维范围，用排他约束表达太重，而摆位只是展示用途，撞了不会出人命，对比 `table_blocks` 的防撞单）。
- 谁来摆：新建桌台自动摆到区域图的第一个空位（从左上角按行扫描）；换区域时摆到新区域的第一个空位；归档让出位置（`pos` 置空），恢复时重新摆到第一个空位。图满了就不摆（`pos` 为空），界面把它列在「未摆上平面图」里，面板里有「摆上平面图」按钮（`placeTable`）。
- 并发：`moveTable`、`placeTable`、`createTable`、`updateTable`（换区域）、`setTableActive` 都先对**区域行**加排他锁再读「同区域已摆的桌」再写，同一区域的摆位串行；加锁顺序统一为「区域 → 桌台行」，不会互相等待。测试里 6 个请求同时抢同一格，恰好 1 个成功。
- 迁移 `0006_table_layout`：加两列和 check；给已有的在用桌台回填位置（每个区域按桌号排序，每行 10 张）。该迁移还包含并行任务 M3.1 的 `branch_special_dates` 表（两边的 schema 在同一次 `db:generate` 里被一起生成了）。

**拖拽与键盘**（`components/floor-plan.tsx`）
- 指针事件（鼠标、手指、笔通用）：按下后移动 4px 以上才算拖拽；吸附到格子；压住别的桌时桌子变红框，松手后退回原位并提示。`touch-action: none` 只设在桌子上，手指在空白处仍然能滚动画布。
- 键盘：Tab 聚焦到桌子，方向键移动一格（出图边界忽略，压住别的桌弹提示），Enter / 空格选中。每张桌有读屏标签（桌号、人数、第几列第几行）。
- 保存：`useOptimistic` + `useTransition`，先在界面上挪，action 失败或断网时自动退回并弹出错误提示，不跳出错页。连按方向键会排队执行。
- 平面图不缩放：1 格 = 32px，指针位移 ÷ 32 就是格数，不需要换算。窄屏上整张图在容器里横向滚动。

**二维码**
- 内容：`<站点地址>/t/<qr_token>`（路径由 `tableGuestPath()` 给出）。**食客页 `/t/<token>` 还不存在，M4.4 实现**；现在扫出来是 404。token 的性质见第 16 节（128 位随机数，不含桌号）。
- 站点地址：优先取后端环境变量 `APP_URL`（不加 `NEXT_PUBLIC_` 前缀，写在 `.env.example` 里），没设置时取当前请求的 `host` / `x-forwarded-proto`，本地开发直接可用。**生产环境必须设置 `APP_URL`**，否则二维码里是员工当前访问的域名。
- 依赖：新增 `qrcode`（及 `@types/qrcode`）。`src/modules/branch-tables/qr.ts` 里 `renderQrSvg`（浏览器和 Node 都能跑）、`renderQrPng`（只在浏览器）。SVG 用 `<img src="data:image/svg+xml…">` 显示，不用 `dangerouslySetInnerHTML`。
- 面板里：预览、完整链接、下载 SVG / PNG（PNG 宽 1024px）、打印（跳到打印页并只印这一张）、「换一个新二维码」（二次确认，旧码立即失效，调用 `regenerateQrToken`）。

**权限与分层**
- 两道防线：proxy 对 `/branch/<id>/settings/**` 给真实 403；页面里 `requireBranchAccess` + `requireRole("branch_manager")`；每个 server action（`settings/tables/actions.ts`）开头自己再查一遍两项，并把 `branchId` 一路传进 service。别家门店的区域、桌台 id 改不动（service 里全部带 `branchId` 限定，返回「不存在」）。
- 错误统一在 `branch-tables/form-errors.ts` 转成 `TablesActionResult`（`invalid` 带字段名、`codeTaken`、`notEmpty`、`spotTaken`、`layoutFull`、`hasUpcoming`、`notFound`），界面按类型显示对应文案；未知错误照常抛出交给出错页。
- 界面出口 `@/modules/branch-tables/components`：`TablesEditor`、`TableInput` 类型。逻辑出口新增：`moveTable`、`placeTable`、`TableSpotInvalidError`、`LayoutFullError`、布局纯函数、`tablesActionError`、`renderQrSvg` / `svgDataUrl` / `tableGuestPath`。

**尚未覆盖**
- 区域排序（仍是创建顺序）；桌子形状、大小、旋转；多选批量移动；撤销。
- 归档只检查未结束的占用，改小容量时检查预订人数（见第 16 节）。
- 二维码打印页只按浏览器默认纸张排版（A4 每页大约 4–6 张），没有自定义尺寸。
- 桌台页和打印页没有自动化的浏览器测试（M5.4 的 Playwright 冒烟只走订座到清台的主流程，没有覆盖它们）；拖拽的纯规则在 `layout.test.ts` 和 `service.test.ts` 里有单测。

---

## 20. 通知发件箱与 WhatsApp 适配器（M3.3 已落地）

代码在 `src/modules/notifications/`，从 `@/modules/notifications` 导出；路由壳在 `src/app/api/notifications/whatsapp/status/route.ts`。M3.3 时只有日志适配器；M5.5 接了 Cloud API 适配器；M6.1 起它改发模板消息（见 §36）。

**发件箱 `notification_outbox`**（透明事务发件箱）
- 业务代码在**自己的事务里**调 `enqueueNotification(input, tx)`，通知和业务数据一起提交、一起回滚：不会「预订回滚了但消息已发」，也不会「预订成功但消息丢了」。入参不合法抛 `ZodError`，事务随之回滚（宁可不订成也不丢通知）。
- 存的是**模板名 + 参数 + 语种**，不是成品文案；文案在投递时渲染。收件人必须是 E.164（`+6591234567`），库外也校验一遍。
- `dedupe_key`（品牌内唯一，如 `reservation:123:confirmed`）：同一件事只入队一次，重复入队返回 `false`。
- 状态：`pending`（含等待重试）→ `sent` 或 `dead`。`dead` = 重试用尽或永久失败，保留 `last_error`，等人工看；目前没有「重发 dead」的界面或接口（运营功能，之后再做）。
- 索引：`(next_attempt_at) WHERE status='pending'`（worker 只扫待投递的行）、`provider_message_id`（回调对号）。

**投递 worker `processDueNotifications({ adapter?, now?, limit = 20 })`**
- 每条通知分三步（M8.1 起）：短事务里 `FOR UPDATE SKIP LOCKED` 领取一条，把 `next_attempt_at` 推到租约到期（发送超时 + 60 秒）并提交；**事务外**发送；按自己的租约时间回写。渠道再慢也不占数据库连接和行锁。**可以同时跑任意多个 worker**：已领取的行不再到期，别的 worker 拿不到。
- worker 在发送途中崩溃 → 行仍是 `pending`，租约到期后重新领取，**至少一次投递**；租约过期、被别人领走后，迟到的结果不覆盖别人的。适配器收到稳定的 `idempotencyKey`（= `dedupe_key`）；WhatsApp Cloud API 不支持幂等键，崩在「已发出、未回写」之间会重发一次。
- 渠道回执只进不退：sent < failed < delivered < read，乱序晚到的旧状态忽略。
- 失败：指数退避 1、2、4、8 分钟（封顶 1 小时，`backoffMs`），共 `MAX_ATTEMPTS = 5` 次，第 5 次失败进 `dead`；适配器抛 `PermanentDeliveryError`（号码没有 WhatsApp、模板被拒等）直接进 `dead`。单次发送 15 秒超时（视为可重试失败），避免一个卡死的适配器拖住整批。
- **次数在领取时记**（M27）：进程在发送途中被杀、或结果写不进库的那一次也算数，不会无限重发；满 5 次仍是 `pending` 的不再发，直接 `dead`，`last_error` 写明可能已经送到过。
- **同一收件人按入队顺序发**（D42，M9.4）：前面还有 `pending` 的（没发、发送中、退避中）就不领后面的，前一条 `sent` 或 `dead` 后放行；别的收件人不受影响。代价：一条一直失败的通知最多挡住同一号码后面的通知约 15 分钟（退避合计）加发送时间。
- **过时的通知不发**（M23）：按通知里的订座开始时间判断，过了开始时间 15 分钟就丢弃，不补发；行标 `dead`，`last_error` 以 `expired` 开头作记录，后面的照常放行。停机很久再启动、或一直重试到订座之后都走这条。改订过的订座，旧时间的那条过时就丢，新时间的照发。候位名单不发通知（D33），以后要是发，按同样的规则用候位时间。
- 返回 `{ sent, retried, dead }`。`dedupeKeyPrefix` 选项只处理某个前缀的行（测试隔离、以后按业务分流）。
- **谁来调用它**：M5.5 已接线——常驻进程 `pnpm worker`（`scripts/worker.mts`，见 §33）。不跑这个进程，通知会一直停在 `pending`。

**适配器接口 `WhatsAppAdapter`**：`send({ to, text, template, locale, bodyParams, idempotencyKey }) → { providerMessageId }`。可重试失败直接抛错，永久失败抛 `PermanentDeliveryError`。本期的 `logAdapter` 只打一行日志（手机号只留后 4 位，不打正文，因为正文含客人姓名），返回 `log-<uuid>`。Cloud API 适配器在 M5.5 / M6.1 接入（发 Meta 审核过的模板消息，`text` 只给日志适配器看，见 §36），worker 与业务代码没变。

**模板 `renderMessage(template, locale, params)`**：`reservation_confirmed` / `reservation_rescheduled` / `reservation_cancelled`（英 / 中；渲染出的纯文本只给日志适配器和测试用，真实外发走 Meta 模板，正文变量由 `templateBodyParams` 给出，见 §36），按预订语种选；日期时间按**门店时区**和语种格式化（英文 `Fri, 18 Dec, 7:00 pm`，中文用 24 小时制）。`Record<Locale, …>` 的类型保证 routing 里新增语种后不补模板就过不了类型检查；库里存着已下线的语种时回落默认语种，不会发不出去。

**入站状态回调（桩）** `POST /api/notifications/whatsapp/status`
- 请求头 `x-webhook-secret` 必须等于后端环境变量 `WHATSAPP_WEBHOOK_SECRET`（常数时间比较）。**变量没设置、或短于 16 个字符 → 503**（宁可不收，不用弱密钥）；头缺失或不对 → 401，响应里不回显密钥。先验密钥、再读请求体，未授权的人发不了大请求体。
- 载荷是我们自己定的简单格式：`{ "events": [{ "messageId": "…", "status": "sent|delivered|read|failed" }] }`，最多 100 条、64KB；格式不对 400、太大 413；找不到的消息 id 忽略。命中的通知把 `provider_status` 更新为回调状态，**只记录，不改 `status`**（失败后要不要重发是运营决定）。
- 密钥只在后端读（`process.env`，没有 `NEXT_PUBLIC_` 前缀），不会进前端代码或构建产物。已写进 `.env.example`（注释掉的一行）。
- （M5.5 已补 Meta 验签、GET 握手和 Meta 载荷格式，并改为先限量读体再验证，见 §33；本段描述的是原来的桩。）这是桩：真实的 WhatsApp Cloud API 用 `X-Hub-Signature-256`（对原始请求体做 HMAC）验签，另有 GET 验证握手，载荷格式也不同；选定服务商后只改 `webhook.ts` 和路由。回调可能乱序（`read` 先于 `delivered`），现在是后到覆盖，接真实渠道时改成只前进不后退。

**测试**（19 + 路由 3 个）：事务回滚连通知一起回滚、去重、非 E.164 拒绝；渲染中英文与回落；成功、退避时间、没到点不处理、5 次后 dead、永久失败直接 dead、重试后成功清空错误、发送超时；多 worker 不重复；日志适配器不泄露号码；回调的 503 / 401 / 400 / 413 / 200。

**尚未覆盖**：~~常驻 worker 的接线、真实适配器与签名验证~~（M5.5 已做，真实适配器未对真实服务验证，见 §33）；dead 通知的重发与告警；~~`reservation_cancelled` / 改期等其他模板~~（M3.5 已加 `reservation_rescheduled`、`reservation_cancelled`，en / zh）；已发送行的清理归档。

---

## 21. 创建预订（M3.2 已落地）

代码在 `src/modules/reservation/create.ts`，从 `@/modules/reservation` 导出 `createReservation`。**没有 UI**，页面是 M3.4。

**`createReservation(input, { now?, clientKey? })`**：预期内的结果以 `{ ok: false, reason }` 返回，入参格式不对才抛 `ZodError`。
入参：`branchId`、`startAt`（`Date` 或带时区的 ISO 字符串，必须正好是某个可订起点）、`partySize`、`guestName`（1–80 字）、`phone`、`locale`、`idempotencyKey`（8–128 位，字母数字和 `_ . : -`）。`clientKey` 是调用方给的限流键，页面 / 路由应传客户端 IP。

步骤：
1. **幂等**：同一个键 → 返回原预订（`replayed: true`），不重复创建，也不计入限流。同一个键内容不同（门店 / 时间 / 人数 / 手机号 / 姓名任一不同）→ `idempotency_conflict`，**不返回别人的预订**。同键并发请求：事务里先拿手机号锁、再查一次键，所以 6 个同键请求同时到达也只产生 1 条预订。
2. **限流**（见下表）。
3. **规则校验**：和 `getBranchAvailability` 用同一份数据（抽出 `loadBookingContext`：营业区间含特殊日期、订座规则、在用桌台）和同一个纯函数 `getAvailableSlots`，但**占用传空**：这一步只回答「这个时间本来能不能订」（营业时间、休息日、提前量、最远天数、人数范围、有没有够坐的桌、是否正好落在时段格上），不看有没有被订走。不合规则 → `slot_unavailable`。起点所属的营业日先按门店本地日期，再试前一天（周五 18:00–02:00 的 00:30 属于周五；按日历减一天，夏令时切换日不是 24 小时）。
   - 这样偏离了「用 `getBranchAvailability` 校验」的字面写法，原因：`getBranchAvailability` 把「被订走」和「本来不可订」都表现为「列表里没有」，读时快照又可能已过期；创建时若用它，晚到的请求会被误报成「不可订」而不是「刚被订走」。占用的裁决只交给数据库的排他约束。
4. **选桌**：候选 = 容量够的在用桌（容量取 `capacity_max`，**容量最小优先**，同容量按 id），先用一次占用快照剔除已被占的桌。
5. **一个事务内**：手机号的事务级咨询锁（`pg_advisory_xact_lock`，同一手机号的请求排队，上限检查和写入之间没有空档）→ 再查幂等键 → 门店行共享锁并复核「仍营业、整段在营业区间里」（`isStillOpen`，不符合返回 `slot_unavailable`）→ 手机号上限 → 插入预订 → 依次 `createBlock(input, tx)`（占桌长度 = 用餐时长 + 清台缓冲，`source = reservation`，`ref_id` = 预订 id），撞排他约束（`TableSlotTakenError`，或桌台刚被归档 `TableNotFoundError`）就换下一张 → 都占不到则抛错，**整个事务回滚**（预订行、占桌、通知一个都不留）→ 返回 `slot_taken` 和最多 3 个离原时间最近的仍可订起点（`alternatives`，给 M3.4 做「推荐相邻时段」）→ 同事务 `enqueueNotification` 写 WhatsApp 确认（`reservation_confirmed`，语种取预订的 `locale`，门店名按该语种取）。
6. 事务内只用 `tx`，不再向连接池取别的连接（20 个请求同时到达、池里只有 10 个连接时也不会互相等死）。

**返回的 `reason`**：`slot_taken`（刚被订走或已满，带 `alternatives`）、`slot_unavailable`、`phone_limit`、`rate_limited`（带 `retryAfterSeconds`）、`idempotency_conflict`。成功返回 `{ ok: true, replayed, reservation, tableId }`。

**默认假设（老板没拍板前按这些来，数字在 `create.ts` 的 `LIMITS`，改一处即可）**

| # | 假设 |
|---|---|
| B1 | 同一手机号、同一门店、同一本地日期，最多 2 个有效预订（`confirmed` / `seated`；已取消的不算）：午市 + 晚市各一个 |
| B2 | 同一手机号全品牌最多 6 个还没开始的 `confirmed` 预订：挡住「一个号订满整个月」 |
| B3 | 限流：同一手机号 10 分钟内最多 8 次创建尝试；同一 `clientKey`（IP）10 分钟内最多 30 次。IP 放得宽，因为商场 / 门店 Wi-Fi 会多人共用一个出口 IP。幂等重放不计入 |
| B4 | **限流是进程内存计数**（`src/lib/rate-limit.ts`），多实例或重启后各算各的，只是尽力而为的第一道闸；B1、B2 在数据库里，是硬上限。多实例上线时把计数换成数据库或 Redis |
| B5 | 手机号归一成 E.164：没写国家码的 8 位号码（3/6/8/9 开头）按新加坡 `+65` 处理，其他号码必须带 `+` 或 `00`。没有 OTP 验证（第 2 节第 3 项） |
| B6 | 未知的 `locale` 回落到默认语种（不拒绝订座）；姓名只去首尾空白，不做其他清洗，展示时由界面转义 |
| B7 | 预订的 `end_at` = 开始 + 用餐时长（客人看到的），占桌长度另外加清台缓冲；规则之后再改不影响已有预订 |

**会员（待 M5.1）**：`members` 模块还不存在，所以这里**没有 upsert 会员**，姓名和手机号直接存在 `reservations` 上。M5.1 建好 members 后要做：① 创建预订时按手机号 upsert 会员（走 members 的 service，事务里传 `tx`）；② 回填已有预订的会员关联（`reservations.phone` 已是 E.164，可以直接对）；③ no-show 记录挂会员。

**测试**（`create.test.ts`、`phone.test.ts`、`lib/rate-limit.test.ts`）：
- 验收：20 个请求同时抢唯一的一张桌，**恰好 1 个成功、19 个 `slot_taken`**，且输家没有留下预订行、占桌或通知；20 个请求抢 2 张桌，恰好 2 个成功且在不同的桌上（说明输家会换下一张桌重试）。
- 小桌优先、满了换大桌、第三个得到 `slot_taken` 与推荐时段；占桌长度含清台缓冲；跨午夜时段；未知语种；通知在同一事务里入队。
- 幂等：顺序重放、6 个同键并发、重放不受限流影响、同键不同内容冲突。
- 各种本来就不可订的时间（不在格子上、开门前、超过打烊、休息日、人数过大 / 超规则）、过去 / 提前量不够 / 太远、停业门店、坏入参（`ZodError`）。
- 防刷：每号每天 2 个（取消的不算、别的门店不受影响）、5 个请求并发时恰好成功 2 个（去掉咨询锁后该测试失败）、全品牌未开始上限 6、手机号 / IP 限流。

**尚未覆盖**
- ~~取消、改期、改桌、到店、no-show~~：M3.5 已做（第 26 节）。
- 拼桌（大团自动拼多张桌）：本期只自动分配单桌，见第 16 节。
- 同一时间有「小桌够坐也有大桌空着」时，没有保留大桌给大团的策略（只是容量最小优先）。
- 会员（见上）；~~`reservations` 没有备注 / 特殊要求字段~~：D8 已加 `note`（≤200 字，§31）。
- 常驻 worker 没接线，所以确认通知现在只会停在 outbox（第 20 节）。

---

## 22. 桌台会话与桌态看板（M4.2 + M2.6 已落地）

### 模块分工（避免循环依赖）
- **qr-ordering**（新模块，遵照第 5 节）持有 `table_sessions`：`openTable`、`moveSession`、`closeSession`、`clearSession`、`listLiveSessions`、`getFloor`；`runFloorAction`（server action 用的封装：执行、翻译业务错误、无论成败都带回最新桌态）。它经 `@/modules/branch-tables` 访问桌台和占用。
- **branch-tables** 只放纯数据和展示：`deriveFloor`（推导桌态）、乐观更新函数、桌卡 / 看板 / 面板组件。它**不导入** qr-ordering，会话以纯数据传进来。依赖方向是 qr-ordering → branch-tables，没有环；reservation 的「到店入座」调 qr-ordering（`openTable` 的 `blockId` 入口，见第 26 节），qr-ordering 不导入 reservation，所以不成环（开台默认时长由 app 层从订座规则读出来传入）。
- 唯一改动 branch-tables 服务的地方：`releaseBlock(id, exec?)` 加了可选的事务参数。`createBlock` 签名没动。

### `table_sessions`（迁移 `0009_table_sessions`）
- 状态：`open`（用餐中）→ `closed`（已关台，待清台）→ `cleared`（已清台，历史）。check 约束保证状态与时间戳一一对应（open 无关台 / 清台时间；closed 有关台时间；cleared 两个都有），人数 1–100 或空。
- **部分唯一索引** `table_sessions_one_live_per_table_uq`：`(table_id) WHERE status IN ('open','closed')`，每张桌同时最多一个活会话。这是开台并发的仲裁者；桌待清台时也不能再开台。
- `branch_id` 是冗余列（桌台本来就属于某店）：范围限定直接按它，不去 join branch-tables 的表。换桌只能换到同店的桌，所以它不会变。
- 外键：`table_id` 和 `block_id` 都是 restrict；`opened_by` 删员工时置空。

### 开台与占用（我选的规则）
- 开台 = 插会话 + 写一条 walk-in 占用 `[现在, 现在+时长)`（`ref_id` = 会话 id），同一个事务。时长默认取门店订座规则里的用餐时长（15–480 分钟），人数可选。
- **和 `table_blocks` 的关系**：开台不会挤掉任何预订。时长内与 active 占用重叠 → `TableBookedError(startsAt)`；预订在后面就提示「几点有订座」并允许缩短到订座前（空档 ≥ 15 分钟）；预订正在进行中就只能换桌。已结束的占用、首尾相接的占用不算冲突。
- 先插会话再占桌，所以抢同一张桌时由唯一索引先裁决（`TableInUseError`），不会出现「两个人都占到桌」。占用被预订抢先时整个事务回滚，不留半截会话。
- 关台：释放占用（`active=false`），这张桌的时段马上可以被订；会话保留 `block_id` 作历史。重复关台原样返回。
- 清台：`closed` → `cleared`。清台前不能再开台。还在用餐的会话不能清台（`SessionStateError`）。
- 换桌：一个事务内占新桌 `[现在, max(原占用结束, 现在+30分钟))`、会话改桌、释放旧占用。新桌有活会话 → `TableInUseError`；时段被订 → `TableBookedError`；任何一步失败全部回滚。新占用沿用旧占用的 `source` 和 `ref_id`（M11）：入座的预订换桌后仍是「预订占用」，订座列表和改容量检查按它找到现在坐的桌。
- 同一会话的关台 / 清台 / 换桌先 `SELECT … FOR UPDATE` 锁会话行，串行执行。
- 关台、清台、换桌都按**会话 id** 操作；开台按桌台 id。这样过期画面上的按钮不会误伤下一桌客人。
- 侧边面板里的结账、已点的菜、代点、换桌、关台记着打开时的 `sessionId`，提交一律用它；轮询发现这桌换了一拨客人（或清台后没人了），`FloorSheet` 关掉面板并提示（M11）。新加的会话类面板要在 `SheetState` 里带上 `sessionId`。
- 错误翻译：撞唯一索引或排他约束时，如果这张桌上已有活会话，报「桌被占用」而不是「有订座」（两个会话抢同一张空桌时后到的会先撞排他约束）。

### 桌态推导（`branch-tables/board.ts`，纯函数）
- 优先级：用餐中 > 待清台 > 已订 > 空桌。有 open 会话 = 用餐中；有 closed 会话 = 待清台；否则，有 active 的**预订**占用且结束时间 > 现在、开始时间 ≤ 现在 + 1 小时（含已开始、客人迟到）= 已订；其余空桌。
- walk-in 占用只是会话的附属，不单独影响桌态；会话自己采用的占用不算「下一个预订」。
- 每张桌还给出 `nextReservationAt`（最近一个没结束的预订的开始时间），用餐中 / 待清台 / 空桌的卡片上提示「几点有订座」，提醒翻台。
- 输出全是数字时间戳，能直接走 JSON。`getFloor` 读桌台、未来 24 小时的占用和未清台的会话，三次读取不在同一个事务里（轮询频繁，偶尔错位一拍没关系）。
- 乐观更新（`applyOpen / applyClose / applyClear / applyMove`）也是纯函数，和推导放在一起测试。

### 看板页面
- 地址：`/branch/<id>`（分店工作台首页，侧栏「桌态」）；本店所有员工、总部管理员可看可操作。
- 布局：桌态筛选（带数量）+ 按区域分组的桌卡网格（`grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]`：1024 宽 4 列，375 宽 2 列）。**没有照平面图画**：平面图一张桌 2×2 格（58px），放不下状态和按钮，整张图 640px 宽。区域内顺序沿用平面图位置（先行后列），没摆上图的排最后。
- 桌卡：桌号、容量、桌态徽章、一两行补充信息（几点到店 / 几位客人用餐多久 / 离座多久 / 下一个订座）、一个主操作按钮，其余操作（换桌、关台、账单、已点的菜……）在点开桌卡后的右侧面板里（≤ 640px 全宽），清台直接生效。
- 数据流：服务端渲染首屏 → 客户端每 4 秒请求 `/api/branch/<id>/floor`。标签页在后台暂停，切回立即补一次；失败或 8 秒没回应都保留旧桌态并提示，登录失效单独提示（`usePoll`，见 §57）。操作：乐观更新 → `POST /api/branch/<id>/floor/<op>`（§59 第 7 条）→ 用返回的真实桌态覆盖；失败（含断网）回滚并马上轮询一次。操作进行中丢弃轮询结果，操作前发出的轮询也作废。
- 骨架屏 `FloorSkeleton`、空状态（没有桌台；经理有跳转按钮）、筛选无结果、错误提示都有。
- 组件（`@/modules/branch-tables/components`）：`FloorBoard`、`FloorSkeleton`、`TableCard`、`TableStatusBadge`；`/dev/tokens` 用的就是这些正式组件。

### 权限
- 页面、操作接口（`floor/<op>`）、轮询接口各自检查：未登录 401（页面跳登录），不是本店员工 403。接口把登录员工的 id 写进 `opened_by`，不信任传来的值。
- 轮询接口在 `/api` 下，不经过 proxy 的路径拦截，所以自己查（`getCurrentStaff` + `canAccessBranch`）。

### 尚未覆盖 / 待拍板
- ~~**超时不走**~~：D9 已做：看板「超时 N 分钟」徽章 + 「延长 30 分钟」按钮，撞上后面的预订就提示、不改（§31）。仍不自动延长。
- ~~到店入座（用预订已有的占用开台）~~：M3.5 已解决（第 26 节）。看板上已订的桌卡现在是「入座」，用预订自己的占用开台；「改按散客开台」仍会和这条预订的占用冲突并提示，这是对的。
- 关台目前手动；M4.6 结账完成时调同一个 `closeSession`，**并且要调 `completeReservationForSession`**（把入座的预订标为已完成，见第 26 节；现在由 `floor/close` 接口手工接线）。
- ~~归档桌台只检查没结束的占用，待清台的桌也能被归档~~：D10 已堵上，有活会话（用餐中 / 待清台）的桌归档被拒（§31）。
- 食客扫码页（M4.4）需要 `getOpenSession(tableId)`，现在还没有。
- 门店时区：看板时间用全局默认时区（Asia/Singapore）格式化，没有按门店时区单独换算（本期门店都在新加坡）。
- 没有接口「撤销开台」：误点开台要关台再清台。

---

## 23. 食客订座页（M3.4 已落地）

> 首页、门店列表、订座步骤和确认页已在 M7.1 重做，**以 §42 为准**；本节的接口、幂等键、时区处理仍然有效。

公开页面，不需要登录。`/book` 选门店（只有一家在营业时直接跳到那家，页内也不再显示「换一家」），`/book/<slug>` 订座（`slug` 就是 §5 里门店的 slug，停业或不存在返回 404）。proxy 的 `STAFF_PATHS` 只匹配 `/login`、`/hq`、`/branch`，`/book` 走 `decidePath` 的 `public`，不查会话也不碰数据库；员工页面照旧 302 / 403（已验证 `/hq` 未登录跳登录）。首页 `/` 加了「订座」入口按钮。

**页面与接口**

| 位置 | 作用 |
|---|---|
| `src/app/[locale]/book/layout.tsx`、`page.tsx` | 食客外壳（品牌 + 语言切换，没有任何员工入口）与门店列表；动态数据放 `<Suspense>`，先出骨架 |
| `src/app/[locale]/book/[slug]/page.tsx` | 取门店、订座规则、门店本地「今天」，渲染 `BookingFlow`；`await connection()` 保证不被预渲染成构建时快照 |
| `GET /api/book/<slug>/slots?date=YYYY-MM-DD&party=N` | 返回 `{ slots: ISO[], nextDates: "YYYY-MM-DD"[] }`。只读、`no-store`、按 IP 每分钟 120 次（进程内存，尽力而为）；当天没有时段时才附带后面 14 天里最多 3 个有空位的日期（`getNextAvailableDates`，固定最多 6 条查询，和天数无关；人数不合规则时不往后找，M9.4）。不返回桌号。过了 0 点，食客页日期条从新的一天开始，选不到当晚（前一营业日）剩下的时段；员工端可以订 |
| `POST /api/book/<slug>/reservations`（M12） | 提交订座。zod 入参当不可信数据，只认在营门店，交给 `createReservation`，客户端 IP（`src/lib/client-ip.ts`，取 `x-forwarded-for` 最后一段，取不到就不按 IP 限流）作为 `clientKey`；返回可序列化的 `BookingResult`（时刻为 ISO 字符串），不返回预订 id |
| `GET /api/book/<slug>/reservations?key=<幂等键>`（M12） | 这个键在本店订出过回 `{ code }`，否则 404；和确认页同一个限流桶（429） |
| `POST /api/book/r/<编号>/cancel`、`/time`（M12） | 客人自助取消 / 改时间（§42），返回 `GuestResult`。已经取消、已经是目标时间的重复请求算成功，不重复发通知 |
| `src/modules/reservation/components/` | `BookingFlow`（客户端）、`BookingSuccess`、`booking-dates.ts`（日期条、午晚市分组、幂等键）、`booking-types.ts`；客户端组件只用相对路径导入模块内部文件，不经 `@/modules/reservation`（避免把 db 打进前端包） |
| `reservation` 新增导出 | `getNextAvailableDates(branchId, fromDate, partySize, {limit, scanDays, now, moving})`（`next-dates.ts`）；`src/lib/time.ts` 新增 `addDays` |

**交互**（两步，详见 §42）：第 1 步人数、日期、时间同屏。人数是按钮（从 `minParty` 起最多 6 个，更多的放进下拉框）；日期条之外可以用日期框选到 `maxDaysAhead`；点一个时间就进入第 2 步。第 2 步左边是这次订的内容、右边填姓名、手机号和选填备注（窄屏上下排），进入时自动聚焦姓名框。成功后跳到确认页，是一张「预订票」：大号时间、日期、人数、门店和地址，点电话链接可直接拨号。

**状态与错误提示**
- 加载：时段格骨架；页面级骨架（Suspense fallback）与真实布局同形。
- 没有时段：空状态 + 后面有空位的日期（点一下就跳过去）；两周内都没有则提示减少人数 / 换日期，并给门店电话。休息日和订满不区分原因（§18 A13 的延续）。
- 加载失败：提示 + 重试按钮。
- `slot_taken`：退回第 1 步并给出 `alternatives`（最近 3 个仍可订的起点），点一下换时段，已填的姓名手机号不丢；同时重新拉时段。`slot_unavailable`：退回第 1 步、提示并刷新。
- `phone_limit`：说明并给门店电话（文案不写具体数字，避免和 §21 的 B1/B2 漂移）。`rate_limited`：按 `retryAfterSeconds` 倒计时（`m:ss`），按钮在倒计时里禁用。
- 网络失败或 10 秒没回应（请求被中断，按钮恢复可点）：提示「再点一次，不会重复订座」，**保留同一个幂等键**。

**幂等键**：浏览器里用 `crypto.getRandomValues` 生成（`randomUUID` 在非 HTTPS 的局域网调试页不可用）。「同一次提交尝试」= 同一份内容（时段、人数、姓名、归一后的手机号、备注）；内容不变的重试复用同一个键。发送前把内容指纹的哈希和键记在 `sessionStorage`（按门店，不存姓名电话原文；`pending-booking.ts`），拿到明确结果就清掉（限流除外：同样内容的上一次结果仍然不明），所以刷新后重填也沿用同一个键。有结果不明的记录时，页面打开时、以及换了内容再提交之前，先 GET 回查：订上了提示「上一次已经订上了」并跳到确认页；没订上才换新键；回查本身失败按网络问题处理、不提交。 回信丢了之后这条预订又被员工改过，原样重发会得到 `idempotency_conflict`：页面清记录前先按原键回查，查到就转到原来那条（M19，`submitWithPending`）。

**时间与语种**：日期条用门店本地日历日（页面在服务端按门店时区算「今天」，不依赖浏览器时钟）并一律以 `timeZone: "UTC"` 格式化，所以不受浏览器时区影响；时刻（时段、成功页）用 `timeZone: <门店时区>` 格式化。预订的 `locale` 取当前界面语种，通知按它选模板。

**默认假设与已知限制**
| # | 内容 |
|---|---|
| C1 | ~~成功页是页面内状态，刷新就没了~~：D19 已做。预订成功后跳到 `/book/r/<公开编号>`，刷新、以后从 WhatsApp 链接点进来都是这一页（§31） |
| C2 | **WhatsApp 确认实际上还发不出去**：outbox 有行但常驻 worker 没接线（§20）。成功页文案写「确认信息会发送到 …」，在接线前这句话还不成立，上线前必须先接 worker |
| C3 | 切换语种会让 `[locale]` 段重新挂载，已选的时段和已填的姓名手机号会丢（员工后台同理）。语种切换放在页头最显眼处，建议食客先切语种再填 |
| C4 | 没有 OTP / 验证码：防刷靠 §21 的手机号上限和限流；`clientKey` 依赖 `x-forwarded-for`，只在可信反向代理之后才可靠 |
| C5 | 备注（D8）已做，选填 ≤200 字；不做会员登录。食客自助取消 / 改时间已做（§42） |

## 24. 共享购物车与下单批次（M4.3 已落地，service 层）

代码在 `src/modules/qr-ordering/cart.ts`，迁移 `0010_cart_orders`。没有界面，食客点单页在 M4.4。

### 规则

- **一桌一个购物车**：挂在开着的会话下，同桌所有手机共用。会话关台后不能再加菜或提交（`SessionClosedError`）。
- **按行改，不整车覆盖**：加一行；+/- 按**增量**改某行数量（`changeCartLineQuantity`，结果夹在 0–20，减到 0 即删除）；删除一行用目标值（`setCartLineQuantity` 0）。两部手机同时加菜各加各的行；同时给同一行点「+」两次都算上（1 → 3），不会互相覆盖（2026-12-16 老板定）。
- **增量幂等**：增量不是幂等操作，每次带 `changeKey`，`cart_changes` 表以 `(session_id, change_key)` 为主键，同一个 key 重试只算一次（迁移 `0012_cart_changes`）。
- **加行幂等**：每次「加」带客户端生成的 `clientKey`，`(session_id, client_key)` 唯一；`clientKey` 同时记进 `cart_changes`，在校验菜品和行数上限之前先查。网络重试不会加出两行：这一行随后被同桌发送了不会又放回购物车，第 50 行的重试也算成功。`cart_changes` 只随会话删除。
- **版本号**：会话上的 `cart_version` 每次改购物车 +1。提交时带上食客看到的版本，对不上返回 `stale` 和最新购物车，让食客确认后再提交。
- **串行**：改购物车和提交都先 `SELECT … FOR UPDATE` 锁住会话行。验收测试：6 部手机同时提交，恰好 1 个批次，其余拿到 `stale`。去掉这把锁，该测试失败（已做变异验证）。
- **提交幂等**：`(session_id, idempotency_key)` 唯一。同一次提交重试返回同一批（`replayed: true`）。
- **价格只在服务端算**：单价 = 本店有效价（含分店改价）+ 所选选项加价，选项按 `priceSelection` 校验。
- **改价先提醒（D39）**：客人页记住每行**第一次看到的单价**（轮询换成新价时不跟着变），提交时作为 `seenPrices` 一起发出。任何一行和现价对不上（涨价、降价都算）就返回 `price_changed`、不下单；页面列出「原价」，按钮变成「按新价格发送」，再点一次就按新价下单。`seenPrices` 只用来比较，不参与算钱；不带时不检查。幂等键先查，所以已经下成的单重试时不会变成「价格变了」。员工代点不做这个提醒。
- **估清**：加菜时售罄直接拒绝；加进购物车后才售罄的行，`getCart` 标 `problem: "soldOut"`、不计入小计。提交时如果有这种行，整单拒绝并列出 `lineIds`，**不替食客自动删**，让他自己删掉或换菜。下架、归档的菜同理（`unavailable`），菜名仍显示。
- **快照**：订单行存下单那一刻的多语言菜名、选项名、单价、数量和行合计，之后总部改名改价不影响已下的单和账单。数据库 check 保证行合计 = 单价 × 数量。
- **批次编号**：同一会话内 `seq` 从 1 递增，给厨房和食客「第几次下单」用。

### 接口（`@/modules/qr-ordering`）

`getOrderingSessionByToken(token)`（扫码：二维码 → 开着的会话，桌没开台返回 null）、`getOpenSession(tableId)`、`getCart(sessionId)`、`addCartLine(sessionId, {itemId, options, quantity, note, clientKey})`、`changeCartLineQuantity(sessionId, lineId, delta, changeKey)`、`setCartLineQuantity(sessionId, lineId, qty)`、`submitCart(sessionId, {expectedVersion, idempotencyKey, seenPrices?})`、`listOrders(sessionId)`。

### 限制和尚未覆盖

- 每行数量 1–20，购物车最多 50 行（防恶意刷）。
- 提交时读菜单不锁菜单行，校验和写批次之间有毫秒级窗口，这期间刚被估清或改价的菜会按读到的样子下进去。厨房出单时人工处理。
- 不合并相同的行：两个人各点一份同样的菜就是两行（谁点了什么更清楚）。
- 扫码者的身份不做校验：拿到桌上二维码就能点这一桌的单。M4.4 已对 token 和 IP 限流（见第 25 节）。
- 下单批次的状态只有 `submitted` / `served`，出单流程见第 27 节（M4.5 已落地，加了 `served_at` 列）。

## 25. 食客扫码点单页（M4.4 已落地）

公开页面 `/t/<token>`（二维码里的路径，§19），免登录。proxy 的 `STAFF_PATHS` 不匹配它，不查员工会话。页面带 `noindex`。它是 §24 购物车接口的界面：菜单卡片 → 选项弹层 → 底部悬浮购物车 → 购物车 / 已点弹层。

### 文件

| 位置 | 作用 |
|---|---|
| `app/[locale]/t/layout.tsx` | 外壳：品牌 + 语言切换（没有员工入口）、`<Toaster>`；内容区不限宽，让吸顶分类栏铺满整行 |
| `app/[locale]/t/[token]/page.tsx` | 校验 token 格式 → 读限流 → `getOrderingSessionByToken` → 取菜单、状态、门店名，渲染 `GuestOrdering`；`<Suspense>` 先出骨架；`await connection()` 保证不被预渲染。会话 id 作 `key`：换了会话（关台后重新开台）整个重建 |
| `app/api/t/[token]/[op]/route.ts` | `POST` 写请求（M12），`op` = add / set-quantity / change-quantity / submit / service；只是把请求体里的会话凭据（`sessionKey`，缺了按 `closed`）、token 和 IP 交给 `guest*` 函数。浏览器端是 `guest-store.ts` 的 `guestApi` |
| `app/api/t/[token]/state/route.ts` | `GET`，同桌同步轮询：返回购物车 + 已点 + 每道菜是否售罄；关台 / token 无效 410，限流 429 带 `Retry-After`。**不用 server action 轮询**：Next 会把 server action 排队串行，轮询会卡在下单后面 |
| `qr-ordering/guest.ts`（服务端） | `withGuestSession`（统一外壳）、`guestAddLine` / `guestSetQuantity` / `guestSubmit` / `guestPoll`、`getGuestMenu(branchId)`、`getGuestState`、`guestLimit` |
| `qr-ordering/guest-types.ts` | 客户端和服务端共用的类型（`GuestCart` 不含会话 id）和 `checkSelection`（与 `priceSelection` 同规则的前端校验副本） |
| `qr-ordering/components/` | `GuestOrdering`（页面）、`DishCard`、`DishSheet`、`CartSheet`、`GuestSkeleton`、`NotSeated`；`guest-store.ts` 是客户端状态机 |

### 安全：每个入口都用 token 重新解析会话

`withGuestSession(token, ip, kind, run)`：token 格式（`^[A-Za-z0-9_-]{8,64}$`）→ 限流 → `getOrderingSessionByToken(token)` → 执行。入口函数的参数里没有 sessionId，客户端夹带的会被忽略（有测试）。token 不合格式、不存在、桌没开台、桌已关台，对外都是 `closed`，页面显示同一个「请找服务员入座」页，不透露哪些码有效。`SessionClosedError` 翻译成 `closed`，zod 校验失败翻译成 `invalid`，其余错误原样抛出。

**限流**（`lib/rate-limit.ts` 的进程内固定窗口，每分钟）：

| 类别 | 按 token（一桌共用） | 按 IP |
|---|---|---|
| 读（页面渲染、轮询） | 360 | 6000 |
| 写（加行、改数量、提交） | 200 | 1500 |

按 IP 放得宽是有意的：餐厅 WiFi 下所有食客共用一个出口 IP，一部手机轮询每分钟约 15 次（读的上限 = 全店 400 部、一桌 24 部；M8.8 放宽，原来约 100 部就会误伤）。真正的保护是按 token。取不到 IP 时只按 token 限。超限返回 `rate_limited`（写接口，200 带 reason）/ 429（轮询）。

### 客户端状态机（`GuestStore`，与 React 无关，有单测）

- **乐观显示**：+/- 写进 `deltas`（行 id → 还没确认的增量，显示数量 = 服务端数量 + 增量），删除写进 `overlay`（行 id → 目标值），选项菜加入时显示成「加入中」的行（`pending`），服务端结果回来后用服务端购物车覆盖。
- **串行发送**：所有改动排队逐个发；+/- 连点合并成一次增量发送；加行如果在等待期间卡片上又点了 +/-，新行建好后把差额作为一次增量接着发。提交在途时，改数量、删除、减一不生效，按钮置灰（加菜照常，进下一单）。
- **超时**：每次请求 8 秒没回应就中断（`postJson`），按网络失败处理，走下面的重试。写请求走接口不走 server action（§59 第 6、7 条），卡住的请求挡不住后面的，不用刷新页面。
- **轮询合并**：每 4 秒一次（标签页在后台暂停，切回立即补一次）；有改动在途时结果丢弃，轮询发出后又有改动完成时结果也丢弃，所以不会刷掉没发完的乐观改动。每个请求 8 秒没回应算失败（M9.1），连续 2 次轮询失败显示「连接断开」提示，成功一次即消失；请求一直卡住时大约 20 秒后才提示。
- **重试**：网络失败自动重试 2 次（400ms、1200ms）。加行带 `clientKey`、增量带 `changeKey`、提交带幂等键，重试都安全。重试仍失败：加行 / 改数量回滚并提示，提交保持同一个键，食客再点一次仍是同一次尝试。
- **回信丢了自动对账**：提交停在「没连上」时，轮询一旦发现购物车版本已经不是那次提交的版本，就拿原来的键再问一次：下过了显示「已发送」，没下过就撤掉错误、回到普通状态。版本对不上的请求不会多下一单。
- **换了一拨客人（D46）**：本机记得的会话和当前不同时，先出确认页（上一餐已结束），点了才进点单页；确认前不显示购物车和已点的菜，服务端渲染阶段只出骨架。第一次扫码、同一会话、`localStorage` 不可用时直接进。
- **幂等键按购物车版本**：同一版本的重试复用同一个键；购物车变了（版本变了）才换新键。
- **提交结果**：`ok` → 「第 N 次下单已发送」（可继续点菜 / 查看已点）；`stale` → 用返回的最新购物车覆盖并提示，让食客确认后再发；购物车已被同桌发空 → 提示去「已点」看；`lines_unavailable` → 标出这些行，不替食客删；`closed` → 关台页。有问题行（售罄 / 下架 / 选项失效）时按钮禁用并说明。
- **菜单刷新**：轮询返回每道菜的售罄状态，卡片 4 秒内变灰。如果菜品集合或任何一道菜的选项变了（`menuShape` 的摘要不同），客户端调 `router.refresh()` 让服务端重新渲染菜单（同一个摘要只刷新一次）。

### 界面

- 375px 优先：页头（品牌 + 语言）→ 门店名 + 桌号徽章 → 吸顶分类标签（横向滚动，滚动时跟随高亮，点击平滑滚动；只有一个分类时不显示）→ 菜品卡片（单列；≥768px 两列）。
- 卡片：左文右图，+ 按钮压在图的右下角。免选项的菜点 + 变成「− 数量 +」步进器；有选项的菜（价格前带「起」）点 + 打开选项弹层，已点份数显示为角标。售罄：整张卡片变灰、图片灰度、「已售罄」标签、没有 + 按钮。没有图片或图片打不开时显示品牌浅底占位。
- 选项弹层（底部弹层）：每组显示「必选」和选几个（选 N 项 / 最多选 N 项 / 选 N 到 M 项）；单选组点另一项就换，可选的单选组点已选项取消；多选到上限后其余项禁用。底部固定：数量步进器 + 「加入购物车 · 实时总价」，必选项没选齐时按钮禁用并说明缺哪一组（提示行始终占位，弹层高度不跳动）。
- 底部悬浮购物车条（品牌色，带件数角标、小计，件数变化时角标弹一下；有问题行时显示「需要处理」）。购物车空但已有下单记录时变成白底的「已点的菜」条。
- 购物车 / 已点弹层：购物车标签有每行 −/+（数量 1 时 − 变垃圾桶）、问题行红框 + 「删除」、小计、税费说明、「送去厨房」；已点标签按下单批次倒序，显示第几次下单、时间、状态（已送厨房 / 已上菜）、行明细和已点合计。桌面端弹层居中，最大宽 `max-w-lg`。
- 文案在 `messages/*.json` 的 `Guest` 命名空间；动效只有交互反馈（卡片步进器出现、角标弹出、已发送对勾），`prefers-reduced-motion` 下关闭。

### 语种

每台手机用自己的 cookie 选语种（页头的语言切换，沿用 §8）。菜名、描述、选项名、分类名整份多语言内容传到浏览器，用 `localize()` 选字，所以同桌不同手机各用各的语种；缺译回落默认语种再回落任意语种。订单行快照（§24）存的是多语言，已点列表同样按本机语种显示。切换语种会让 `[locale]` 段重新挂载，在途的乐观改动会丢（已发出的不受影响，重载后以服务端为准）。

### 默认假设与已知限制

| # | 内容 |
|---|---|
| D1 | 同一道免选项的菜，卡片上的 +/- 改的是**最后一行**；两部手机同时点同一道菜的 + 时，如果各自改的是同一行，~~后到的目标值会覆盖先到的~~ 已改为增量，两次都算上（2026-12-16）。同桌看到对方的改动不超过 4 秒 |
| D2 | 菜单内容（名称、价格、描述、图片）的改动要刷新页面才会更新；上下架和选项改动会触发自动刷新，售罄状态 4 秒内同步 |
| D3 | 没做在线支付（备注和呼叫服务员已由 D31 做了，见 §47） |
| D4 | 轮询每次读购物车、已点和菜单三份数据；同时在线手机很多时是主要的读压力，量大了再换推送（SSE）或把菜单售罄状态缓存几秒 |
| D5 | 限流在进程内存里，多实例部署或重启会各算各的（同 §23） |
| D6 | 二维码里的路径是 `/t/<token>`，不带语种前缀；§4 目录树里写的 `(guest)/t/[tableToken]/` 实际是 `app/[locale]/t/[token]/`（和 `/book` 一样没有 `(guest)` 分组） |


---

## 26. 预订管理（分店端）与预订入座（M3.5 已落地）

代码在 `src/modules/reservation/manage.ts`（service）、`manage-types.ts`（客户端可直接导入的类型和乐观更新纯函数）、`components/reservation-board.tsx` + `reservation-sheets.tsx`（界面），页面 `/branch/<id>/reservations`，侧栏「订座管理」。迁移 `0011_reservation_session`（`reservations.session_id`，外键 restrict）。

### 依赖方向（决定，别反过来）
`reservation → qr-ordering → branch-tables`。
- **qr-ordering 不认识预订**：`openTable(branchId, { tableId, blockId, … }, now, exec?)` 多了一个可选的 `blockId`：给了它，就**采用这条占用**（不再新建 walk-in 占用），并校验它是本店这张桌上仍有效的预订占用（来源 `reservation`、`active`、桌号一致，否则 `BlockNotUsableError`）。校验只用 branch-tables 的新接口 `getBlock`。不给 `blockId` 时走原来的散客路径，行为没动。`exec` 让会话和预订状态能在 reservation 的事务里一起提交 / 回滚。
- **reservation 调 qr-ordering**：`seatReservation` 在一个事务里「锁预订行 → 校验 → `openTable(…blockId…, tx)` → 预订改 seated、写 `session_id`」。
- **看板上要显示预订的客人**：`getStaffFloor(branchId)`（reservation 导出）= qr-ordering 的 `getFloor` + 按 `FloorTable.reservationId` 补客人姓名和人数（`FloorTable.reservation`）。看板页、轮询接口、所有看板操作接口都改用它；`runFloorAction` 多了第三个参数 `load`。
- **关台要把预订标为已完成**：qr-ordering 的 `closeSession` 不能反过来调 reservation，所以由 app 层的 `floor/close` 接口先关台（M8.1 起走 billing 的 `closeWithoutPayment`，见 §51）再 `completeReservationForSession(branchId, sessionId)`（按 `reservations.session_id` 找，不是 seated 或没有对应预订就什么也不做）。**M4.6 结账完成时也要调同一个函数**，别漏。这一步在付款 / 关台的事务之外：失败只记日志，不影响付款或关台的结果，清台（`floor/clear`）时会再补一次（M10.2）；两次都失败的，由通知 worker 每小时调 `completeEndedSeatedReservations` 把会话已关台或清台的 `seated` 预订标为 `completed`（只改状态，不发通知，M29）。换桌（`moveSession`）会换占用，所以链接放在会话上而不是占用上。

### 状态机
`confirmed →（入座）seated →（关台）completed`；`confirmed →（取消）cancelled`；`confirmed →（未到店）no_show`。其余转换一律 `bad_state`。重复同一个操作（取消已取消的、入座已入座的、未到店已未到店的）原样成功，`changed = false`，不重复发通知。没有单独的「已到店、等位」状态：到了就入座（`schema` 的状态集没改）。

### 操作（全部：预订行 `FOR UPDATE` 锁 + 占桌 + 状态 + 通知同一个事务）
预期内的拒绝都以 `{ ok: false, reason }` 返回，不抛错；server action 再带上最新的当天列表。

| 操作 | 规则 |
|---|---|
| `cancelReservation` | 释放占用（时段马上能再订）；同事务入队 `reservation_cancelled`（en / zh 模板，语种取预订的 `locale`，`dedupe_key = reservation:<id>:cancelled`）。预订开始时间已过的取消不发通知。已入座 / 已完成 / 已未到店不能取消 |
| `markNoShow` | 开始时间之前 → `not_started`（要取消请用取消）；之后任何时候可以。释放占用，不发通知 |
| `changeReservationTable` | 新桌必须在用、本店、`capacityMax ≥ 人数`（不开例外，系统没有拼桌）。**先在新桌占住同样的时段，再放旧桌**；新桌被别的预订占着 → `table_taken`，整体回滚，旧桌原样。换到当前桌是空操作 |
| `changeReservationTime` | 新起点用和线上订座同一套规则校验（`findBookableSlot`，从 `create.ts` 抽出，两边共用），但是**员工口径**：不受最短提前量 / 最远天数 / 在线可订人数限制，起点仍不能早于现在。候选桌：先原桌，再其他坐得下的（小桌优先）。原桌的新旧时段常常互相重叠（往后挪 30 分钟），所以对原桌是「放旧占用 + 占新时段」放在**一个保存点**里，新时段被占就退回原样；换桌的候选是「先占新、成功后再放旧」。都占不到 → 整个事务回滚、`slot_taken` + 最多 3 个附近仍可订的起点（把这条预订自己的占用当作空的）。用餐时长沿用预订原来的（时间格和校验也用它），占桌另加现在的清台缓冲。事务里和新订座一样拿门店共享锁复核营业时间。同事务入队 `reservation_rescheduled`（新时间，`dedupe_key` 带新占用的 id，每次真的挪动各发一条，来回改到同一时间也会发，M9.4） |
| `seatReservation` | 见下 |

### 入座的时间规则（默认假设，老板没拍板前按这些来；数字在 `manage-types.ts`）
| # | 假设 |
|---|---|
| C1 | **提前入座**：最早提前 60 分钟（`EARLY_SEAT_MINUTES`），更早 → `too_early`（带最早可入座时间）。提前入座时占用的起点挪到入座这一刻（M21，`extendBlockStart`，只往前不往后），所以「现在 → 预订开始」这段别人订不进来；这段里已经有别人的占用（前一桌没来 / 没走，或刚被订走）→ 排他约束拒绝，`table_taken`，整次入座不生效。桌上还有没清的会话 → `table_in_use`（用餐中 / 待清台） |
| C2 | **迟到**：入座不限制，直到这条预订的用餐时段结束（`end_at`），之后 → `too_late`（标未到店，或按散客开台）。迟到入座**不顺延**：占用仍到原来的结束时间，后面的预订不会被挤，客人少吃一会儿 |
| C3 | **迟到的提示**：开始时间 + 15 分钟（`LATE_AFTER_MINUTES`）后，列表上的状态徽章变成「迟到」，仅提示；不会自动释放桌，也不会自动标未到店 |
| C4 | **未到店**：开始时间之前不能标；之后任何时候可以标（没有自动 no-show，也没有强制等待时长） |
| C5 | 入座后桌立刻是「用餐中」，会话人数取预订人数，预计结束 = 预订占用的结束时间（含清台缓冲） |

### 看板（M2.6）怎么跟着变
- 已订的桌卡显示「几点到店」+「姓名 · 人数」，按钮是「入座」（原来是「开台」）；点开面板显示预订信息，**「客人入座」**或**「改按散客开台」**（散客路径不变，仍会和这条预订的占用冲突并提示几点有订座）。已订但查不到预订信息的桌（理论上不会）仍给「开台」。
- 入座被拒时的提示：`too_early`（几点起可入座）、`too_late`、`table_taken`、`no_table`、桌上还有人 / 待清台（复用 `inUse`）。
- 这就解决了第 22 节「已订的桌点开台会和预订自己的占用冲突」的遗留问题。

### 预订列表页
- `/branch/<id>/reservations?date=YYYY-MM-DD`（默认门店本地今天；乱写的值当作没传）。本店所有员工可看可操作（和看板一致）；页面、每个 server action 都再 `requireBranchAccess`，别店的预订 id 一律「不存在」。
- 一天 = 门店本地 0 点到次日 0 点（按开始时间）；跨午夜营业的 00:30 订座会出现在**次日**的列表里。
- 每行：开始 / 结束时间、姓名、人数、桌号（来自预订名下的占用，含已释放的，所以取消 / 未到店 / 用餐结束后仍看得到原来的桌）、电话（`tel:` 链接）、状态徽章；已确认的预订有「入座」「改时间」「改桌」，「更多」里是「标记未到店」「取消预订」（都有确认面板）。
- 改时间面板：日期选择 + 当天可改到的时间格（服务端按员工口径、忽略自己的占用；时间格按门店**自然日**给，所以周五晚营业到 02:00 时，00:30 出现在周六那天——取当天和前一个营业日两份时间格，只留落在这个自然日里的；列表从 M7.5 起按营业日，见 §46）；冲突时回到面板、重新取一次时间格（刚被订走的那个消失）并摆出附近可订的时间。改桌面板：只列坐得下、该时段空着的桌。
- 乐观更新：点了先改界面，server action 返回当天最新列表后覆盖；失败（含断网）整体退回并提示。操作进行中不接受自动刷新的结果。每 20 秒轮询 `GET /api/branch/<id>/reservations[?date=]`（M10.4，`usePoll`；标签页在后台时暂停，切回和每次操作后立即补一次），线上新订座和别的平板的改动自动出现。页面首屏和接口共用 `getReservationBoard`；地址里没带日期时轮询也不带，营业日一换就跟过去。连不上时保留最后的数据并提示，登录过期显示重新登录。「现在」按服务端时间算（数据到达时记下和本机的时间差），平板时钟不准也不会误报迟到。有骨架屏、空状态（含「过去的日期」文案）、加载 / 失败重试（面板里）、错误提示。375px 单列，平板横屏同一布局拉宽。

### 其他改动
- branch-tables：新增 `getBlock(branchId, id, exec?)`、`getActiveBlockByRef(branchId, source, refId, exec?)`；`FloorTable` 多了 `reservationId` / `reservation`，`BoardBlock` 多了可选 `refId`，`FloorActions` 多了 `seat`，纯函数 `applySeat`。
- notifications：新增模板 `reservation_rescheduled`、`reservation_cancelled`（en / zh）。
- reservation 的 `getBranchAvailability` 多了可选的 `{ staff, ignoreReservationId }`。

### 测试（`manage.test.ts`、`manage-types.test.ts`、`board.test.ts`）
连库：列表（日期边界、跨店隔离、取消后仍显示原桌）；取消（释放后同时段能被别人订走、通知在同事务入队并按语种渲染、幂等、已入座拒绝、跨店不存在、开始后取消不发通知）；未到店（时间门槛、释放、幂等）；改桌（先占后放、被占 / 太小 / 跨店拒绝且不变、候选列表）；改时间（原桌内平移、原桌忙时换桌、冲突返回附近时间且原样不变、不可订时间、员工不受最短提前量限制、忽略自己的占用）；入座（**复用占用：没有第二条占用、看板显示用餐中、关台释放的就是这条占用**、换桌后仍能标完成、时间规则、桌上有人 / 待清台回滚、提前入座撞前一桌、`openTable` 只认有效的预订占用、散客路径不变）；并发（两个员工同时改同一预订、同时取消和入座恰好一个赢且数据一致、**改时间和食客订座抢同一时段恰好一个赢**（重复 6 轮）、两条预订同时换到同一张空桌）。

### 尚未覆盖 / 待拍板
- C1–C5 的数字（60 分钟、15 分钟）和「迟到不顺延」是否合适。
- ~~员工不能改人数、姓名、电话；不能代客新建预订~~：D12 已做（§31）。
- 没有自动 no-show。候位见 §46。
- 改约、取消通知只入 outbox，和确认通知一样**停在 pending**，等 worker 接线（第 20 节）。
- 超时不走已由 D9 处理（延长按钮 + 超时徽章，§31）；迟到入座时占用不顺延的结果是：客人坐过预订结束时间后，桌仍显示用餐中，但占用已过期（看板会显示超时）。
- 看板换桌后，订座列表和时间轴跟着显示新桌（新占用沿用预订来源，M11）。
- 列表没有搜索 / 状态筛选 / 分页：一天的预订量级不需要。

### 顺手修的两个并发 / 测试问题（M3.5 联调时发现）
- **占桌死锁**：`createBlock` 原来只对桌台行加共享锁。两个事务同时往排他约束里塞重叠的占用时，各自都看到对方未提交的那一行、互相等待，Postgres 挑一个报 `40P01` 死锁（要等 1 秒的死锁检测，整套测试在负载下 20 并发订座那条会超时）。现在改成 `FOR NO KEY UPDATE`：同一张桌上的占用排队，后到的等前一个提交后直接得到 `23P01`（`slot_taken`）。它仍和 `setTableActive` 的 `FOR UPDATE` 互斥（归档和占用不会同时漏过），和外键检查的 `FOR KEY SHARE` 兼容。`errors.ts` 新增 `isDeadlock`，`createBlock` 把 `40P01` 也当作「时段被占」（兜底，牺牲品所在的保存点可以回滚）。
- **开台和换桌的死锁**（M16）：开台原来先写会话、到 `createBlock` 才锁桌台行，换桌是先锁新桌、再改会话上的桌号，两者抢同一张空桌时顺序相反，互相等。现在 `openTable` 事务一开始就 `lockTable`：往 `table_sessions.table_id` 写的地方一律先锁桌台行。
- **通知测试串号**：`notifications/service.test.ts` 的收件号码原来和订座 action 的测试相同（后者按收件号清理发件箱），并行时会互相删行；改成自己的号码。
- 已知仍会误伤的测试卫生问题（不属于 M3.5，没改）：`auth/service.test.ts` 的 afterAll 不清 `wrong-*` / `deactivate-*` 的登录失败记录，短时间内连跑很多遍会触发 15 分钟窗口的限流；`create.test.ts` 在超时失败时 afterAll 清不掉，会留下 `crt-*` 门店和预订，让同一手机号撞 `phone_limit`。测试库里这类残留要手动清。

---

## 27. 出单列表（厨房 / 吧台，M4.5 已落地）

页面 `/branch/<id>/kitchen`，侧栏「出单」（`Kitchen` 图标）。本店所有员工都能看、能标记（和看板、估清一样）；页面再 `requireBranchAccess`；`GET /api/branch/<id>/kitchen`（轮询）和同一地址的 `POST`（出菜 / 撤销 / 知道了）自己查登录和门店（401 / 403，`no-store`）。迁移 `0013_kitchen_tickets`。

### 数据与规则
- `order_batches` 加 `served_at`（可空）+ check `(status = 'served') = (served_at IS NOT NULL)`（状态和时间戳一一对应，绕过 service 也写不出不一致的数据）+ 部分索引 `order_batches_open_idx (branch_id, created_at) WHERE status = 'submitted'`。
- **一张票 = 一个批次**，可以整张出，也可以按菜出（D32，`order_lines.served_at`，见 §44）。「整单撤销」只撤回让它出齐的那一次操作，最后出菜时间只在还有剩余份数的行里找。
- 列表（`listKitchenTickets(branchId, now)`，`qr-ordering/kitchen.ts`）：
  - 待出：本店、`status = submitted`、**所在会话仍是 `open`（用餐中）**，下单最早的在前。桌已关台（`closed` / `cleared`）的票不再出现：客人已走，厨房不该再为它出菜（厨房屏还没刷新时点「已出」会被拒，回「这桌已关台」；已经出过的重发仍算成功，M19）；批次仍留在库里，M4.6 结账照常读。
  - 最近已出：同样限定本店 + 会话仍 `open`，`served_at` 在最近 **30 分钟**（`RECENT_SERVED_MINUTES`）内，刚出的在前，最多 50 张。
  - 每张票带桌号（经 branch-tables 的 `listTables`，含已归档的桌）、批次序号、下单时间、行（多语言菜名快照、选项、数量、备注）。**不带价格**。
- `markBatchServed(branchId, batchId, now)`：事务里先锁桌台会话行（和关台、结账串行），把还没出的行一起标记，再按行重算批次状态——多部平板同时点，恰好一次 `changed: true`，其余 `changed: false`；不是本店的批次 → `not_found`（别店的批次 id 一律当作不存在）。
- `undoBatchServed(branchId, batchId)`：同样先锁会话行，只撤回让它出齐的那一次操作，幂等；桌已关台 → `session_closed`（撤销了也不会出现在列表里）。撤销后票按**原来的下单时间**回到队列原位，不是插到队尾。
- 标记 / 撤销没有时间限制（界面只展示 30 分钟内的）；标记不要求会话仍在用餐（已关台的桌补标也无害）。

### 界面（`qr-ordering/components/kitchen-board.tsx`）
- 平板横屏为基准：≥768px 两列、≥1536px 三列，375px 单列。桌号 30px 粗体，数量和菜名 20px 以上；底部整宽的大按钮「已出」（48px 高）。
- **票龄配色**（全部 design token）：下单不足 **10 分钟**（`WARN_AFTER_MINUTES`）中性边框；**10–20 分钟**琥珀（`status-dining`）；**20 分钟起**红色（`destructive`）。两个数字在 `kitchen-types.ts`，改一处，页面顶部的图例文案自动跟着变。
- **时钟用服务器的**：接口返回 `now`，客户端记下「服务器时钟 − 本机时钟」，票龄按校准后的时间算，平板自己的时间不准不影响颜色档。每 10 秒刷新一次显示（精度是分钟）。
- 菜名按**这台设备的界面语种**显示（`localize`：缺译回落默认语种，再回落任意语种）；选项显示成「组名: 选项名」；备注单独一块琥珀底，防止漏看。
- 「最近已出」默认折叠，显示张数，展开后每张有「撤销」。
- 轮询、乐观更新、回滚的做法与桌态看板（§22）一致：4 秒一次，标签页在后台暂停、切回立即补一次；操作进行中丢弃轮询结果；操作是可中断的 `POST`（`postJson` 8 秒超时，不用 server action，见 §59 第 6 条），一个请求没回应不挡别的点按，超时后退回并可原地重点（操作全是「设为」，晚到或重发不会反向；几个操作同时在途时个别菜可能短暂闪回，下一次轮询对齐）；点「已出」票立刻移到「最近已出」，服务端返回的真实列表再覆盖；失败（含断网）整体退回并弹提示；连不上或 8 秒没回应时保留最后的列表并显示提示条，登录失效单独提示（§57）；操作失败只退回列表，不动时钟。骨架屏、空状态（「没有待出的单」）齐全。
- 食客「已点」列表读的是同一个 `status`：厨房标已出，食客页下一次轮询（≤4 秒）里该批次徽章从「已送厨房」变「已上菜」；撤销则变回去。（M4.4 的 `listOrders` / `GuestOrder.status` 本来就带这个字段，没改动。）

### 默认假设与已知限制
| # | 内容 |
|---|---|
| E1 | 不区分厨房和吧台：一家店一个列表，所有批次都在里面。要分档口，需要给菜品加「出品档口」字段，再按档口过滤 / 拆票 |
| E2 | 新单提示音（D17）已做：默认开，每台设备可关（存在本机），只对页面打开后才到的票响，浏览器要求先点一下页面（§31）。仍没有弹窗；靠 4 秒轮询。出单页不在前台（切走、熄屏）时不轮询也不响，切回来补拉一次；要不要后台也响，待定 |
| E3 | 待出列表不分页：一家店同时待出的票量级是几十张；`order_batches_open_idx` 只索引未出的批次，已出的批次越积越多也不影响它 |
| E4 | 已关台的桌里没出的票会从列表消失（见上）。D16 已加关台 / 结账前的二次确认：列出没出的单，确认后才关（§31） |
| E5 | 阈值 10 / 20 分钟是我定的默认值，没有按菜品的出餐时长区分（饮料和炖菜用同一把尺） |
| E6 | 没有厨房小票打印；没有「已接单 / 制作中」中间状态（只有 submitted ↔ served） |

### 测试（`kitchen.test.ts`，连库 13 个）
列表（按下单先后、桌号 / 序号 / 多语言快照；**别店的票绝不出现**；关台的桌掉出列表；最近已出只含 30 分钟内且刚出的在前）；标记（移到已出、重复标记 `changed = false`、**8 个并发标记恰好一次状态变化**——去掉 `status = 'submitted'` 条件后该测试失败，已做变异验证）；撤销（回到原位、重复撤销无操作、关台后拒绝）；并发标记 + 撤销后状态与 `served_at` 始终一致；别店批次 `not_found` 且不被改动；乐观更新纯函数与票龄档的边界。

## 28. 结账（M4.6 已落地）

代码在 `src/modules/billing/`（`service.ts`、`tax-rules.ts`、`api.ts`、`components/`），迁移 `0015_bills_tax_rules`。依赖方向：billing → qr-ordering（读订单批次、关台）→ branch-tables；qr-ordering 不认识 billing。

### 税费规则 `tax_rules`

- 每店每种订单类型（`dine_in` / `takeaway`）一组，`seq` 即计算顺序，`(branch_id, order_type, seq)` 唯一；`rate_bp` 0–10000。
- 默认（新加坡）：堂食 Service Charge 10%（不级联）→ GST 9%（级联，基数含 SC）；外带只有 GST 9%。迁移给已有门店补上，种子脚本 `seedTaxRules` 可重复执行，总部新建门店时 app 层调 `seedDefaultTaxRules`。
- 缺规则时结账报错（`MissingTaxRulesError`），不悄悄免税；要免税就配一条 0%。
- 经理在 `/branch/<id>/settings/tax` 编辑（整组替换，咨询锁串行）。

### 账单 `bills`

- 一个会话一张（`session_id` 唯一）。行和费用都是快照（jsonb），价格来自订单行快照，税费来自当时的门店规则（`calculateBill`）。
- 付款前每次打开都按当前全部批次重算，新加的菜会进来；付款后冻结。
- `markBillPaid` 一个事务：锁会话行 → 重算 → 合计和员工看到的 `expectedTotalCents` 对不上就返回 `stale`（账单已刷新、不付款）→ 冻结为已付（记付款方式：现金 / 刷卡 / 其他，没有真实支付）→ 关台（释放占用）。多个员工同时点只改一次，其余拿到同一张已付账单；`floor/pay` 接口带回 `alreadyPaid`，记下的付款方式和这次选的不一样时，界面说明实际记的方式（M11）。
- 关台之后由 app 层调 `completeReservationForSession`（预订标为已完成）。关台只有一条路径（`floor/close` 和 `floor/pay` 接口共用这一步）；这一步失败时由清台补上，再漏的由 worker 补扫（§26）。
- 下过单却没付款时，普通「关台」被拦截，提示先结账；只有分店经理及以上可以「不收款关台」（免单、客人跑单）。没点过菜的桌可以直接关。
- 没有接支付通道，`markBillPaid` 只记店员选的付款方式。原来的 `PaymentProvider` 占位接口没有实现也没有调用方，M10.2 已删；真接通道时按它的回调模型设计，异步确认大概率要多一个 pending 状态。

### 验证

- 测试：账单合计与 `calculateBill` 一致（堂食、外带）、快照不受改价影响、付款前重算、付款后冻结、并发付款 / 并发生成只一张、缺规则报错、门店隔离、关台拦截。
- 浏览器（2026-12-17，主会话，1024 中文，分店经理）：开台 → 食客页点 4 杯薏米水（$10.00）→ 关台被拦 → 结账：小计 $10.00、Service Charge $1.00、GST $0.99（基数 $11.00）、合计 $11.99 → 刷卡付款 → 待清台 → 清台；数据库里账单、会话、占用状态都对。

### 尚未覆盖

- 打印小票、拆单 / AA、折扣、小费、退款。
- 外带下单入口还没有：账单类型目前默认堂食。
- 375px 下的账单面板没有单独走查（子代理在走查中途因额度中断）。
- 结账时厨房还有没出的单：D16 已加确认（§31）。

## 29. 跨店会员（M5.1 已落地）

代码在 `src/modules/members/`，历史统计在 `src/modules/reservation/member-history.ts`，页面 `/hq/members`（仅总部管理员），迁移 `0014_members`。

- **会员表只存身份**：`(brand_id, 手机号 E.164)` 唯一，存姓名、语种、首次 / 最近出现时间。**线上订座不改已有会员的姓名**（D44，M10.4）：线上只凭一个手机号，填别人的号码不能改掉别人的名字；员工代订、员工改预订资料时才改（`upsertMember` 的 `overwriteName`）。语种和最近出现时间每次订座都更新；预订上始终保留客人自己填的姓名。员工只改一条预订的手机号时，这条预订上的姓名会写到新号码的会员上。到店、no-show、取消、已点金额都由预订现算，不存计数，避免和预订漂移。
- **依赖方向**：reservation → members。订座时在 `createReservation` 的同一个事务里 `upsertMember`（一条 `INSERT … ON CONFLICT`，同号并发订座只有一行会员；预订回滚会员也不会留下）。members 不导入 reservation，页面在 app 层把两边拼起来。
- **回填**：迁移里给已有预订的每个手机号建会员（取最近一次预订的姓名、语种），可重复执行。
- **列表**：按最近出现倒序，每页 20 条；搜索姓名，或输入看起来像手机号时按号码片段匹配（`%`、`_` 当字面字符）。列表里手机号只露前 3 位和后 4 位，完整号码只在详情页出现，也不写日志。
- **详情**：跨店最近 50 条预订（门店、时间、人数、状态）和统计。金额是每条预订所挂会话的**实收**（已付账单合计，M5.2 起；原先是下单批次小计）。
- **权限**：非总部角色访问 `/hq/members` 得 403（2026-12-17 用分店经理账号在浏览器里确认）。

### 尚未覆盖

- ~~「实收」~~：M5.2 已改为按已付账单汇总（§30）；会员详情的金额现在是实收，没结账的显示「—」。
- 会员合并（换号）、营销同意、导出。~~删除（个人数据请求）~~：M6.3 已做「匿名化」（§39）。
- 总部管理员视角的界面走查没有做完（子代理在走查中途因额度中断；主会话没有总部账号的登录态，没有为此读取测试密码）。界面逻辑由连库测试覆盖。

## 30. 总部经营看板（M5.2 已落地）

页面 `/hq`（仅总部管理员，侧栏「总览」）。原来 `/hq` 上的门店列表搬到 `/hq/branches`（侧栏「门店」），新建 / 编辑门店后的返回地址、门店不存在的重定向都跟着改了。迁移 `0017_stats_indexes`（只加索引，不改表结构）。

### 谁做什么（跨模块只走出口，app 层拼装）
| 层 | 文件 | 职责 |
|---|---|---|
| billing | `stats.ts`：`getRevenueByBranchDay`、`getChargeTotalsByBranch`、`getPaidTotalsBySessions` | 已付账单按门店 / 日汇总（小计、实收、张数）；各项费用按名字汇总；一批会话的实收（会员历史用） |
| reservation | `stats.ts`：`getBookingStatsByBranchDay` | 预订按门店 / 日计数（全部、到店、未到店、取消、预计 / 实际人数、逾期未处理） |
| qr-ordering | `stats.ts`：`getSessionStatsByBranchDay` | 开台数、到店人数、没填人数的会话数（含「已结束」口径）按门店 / 日 |
| branch-tables | `stats.ts`：`countActiveTablesByBranch` | 各店在用桌台数（翻台率分母） |
| lib | `stats-window.ts` | 每店时间窗 `BranchWindow`、SQL 里 `JOIN (VALUES …)` 的写法 |
| app | `hq/_dashboard/`：`range.ts`（地址栏 → 日期范围）、`dashboard.ts`（`getDashboard`：权限 + 取数）、`compose.ts`（纯函数 `buildDashboard`：算比率、补零、品牌合计）、界面 | 拼装；**不读任何表** |

每个聚合都是一条 `GROUP BY (branch_id, 本地日期)` 的原生 SQL：`JOIN` 一个 `VALUES` 做的「每店窗口」表（`branch_id, 时区, 起, 止`），时间条件走索引，日期用 `to_char(时刻 AT TIME ZONE 该店时区, 'YYYY-MM-DD')`。没有数据的日子不返回行，由 `buildDashboard` 补零。新增索引：`bills (branch_id, paid_at) WHERE status = 'paid'`、`table_sessions (branch_id, opened_at)`（订座已有 `(branch_id, start_at)`）。

### 日期范围与多时区
- 范围是**日历日** `[from, to]`（含两端），预设：今天、近 7 天（今天和前 6 天）、近 30 天，或自定义（原生日期控件，GET 表单，地址栏 `?range=custom&from=…&to=…`，可分享）。自定义最长 **92 天**（每天一根柱子）；颠倒、不存在的日期（2 月 30 日）、乱写、超长都不报错，回落到近 7 天并提示。
- **每家门店按自己的时区和营业时间**把日期范围换成一天一个营业日窗口（`getBusinessDays`，M8.3 起，口径见 §55；夏令时当天自然是 23 / 25 小时）。东京店的「12 月 17 日」是东京的 17 日，新加坡店的是新加坡的 17 日；品牌合计按日期标签对齐，不是同一个 UTC 瞬间。
- **品牌合计和每日趋势图按「日期标签」对齐**，不是同一个 UTC 瞬间：趋势图上 12-17 这根柱子 = 各店各自的 12-17 之和。
- 「今天」用**品牌基准时区**（`defaultTimeZone` = Asia/Singapore）的今天，页面上写明。跨时区的店在基准日零点附近，它自己的「今天」可能还没开始或已过一天，这是预设的已知误差；要精确就用自定义范围。
- 一个事件算哪一天：营业额按**付款时刻** `paid_at`，订座按**预订开始时刻** `start_at`，开台按**开台时刻** `opened_at`，都落到门店的**营业日**（M8.3 起，§55）：周五营业到凌晨 2 点，周六 02:30 付的单仍算周五。和日结、分店预订列表同一个口径。

### 指标定义
| 指标 | 定义 |
|---|---|
| 营业额 | 已付账单（`status = paid`）的**实收合计**，含服务费和税。未付款 / 还开着 / 免单关台的不算。显示小计（不含费用）、张数、各项费用（按账单快照里的**名字**分项：税费规则可配置，不硬编码「GST」；规则中途改名会分成两项） |
| 到店人数（Covers） | 当期开台的会话里已填人数的人数合计（含没有预订的散客）；另显示开台数和「没填人数」的开台数 |
| 订座数 | 当期开始的全部预订（含取消、未到店） |
| 未到店率 | 未到店 ÷（到店 + 未到店）。**取消和还没有结果的预订不进分母**；开始时间已过却仍是「已确认」的预订单独报「N 个还没标记」，因为它们会让这个率偏低 |
| 取消 | 取消数，及占全部预订的比例 |
| 翻台率 | 开台数 ÷（在用桌数 × **有开台的天数**）= 每桌每个营业日坐几拨。「有开台的天数」= 该店这个范围内至少开过一桌的营业日，所以店休日不稀释；品牌合计按桌日加权（不是各店比率的平均）。桌数是**现在**的在用桌台（桌台改动没有历史）；店里一桌都没有时为「—」 |
| 人均消费 | 营业额 ÷ 已结束（不在用餐中）开台的到店人数。只要有一桌已结束的开台没填人数就显示「—」并说明，不拿残缺的分母算 |

比率分母为 0 时一律是 `null`，界面显示「—」，不显示 0% 也不出 NaN。

### 界面
- KPI 行（营业额是唯一的主数字，其余 6 块）→ 每日趋势图 → 分店对比表 → 折叠的「这些数字怎么算的」。日期筛选单独一行，在所有内容之上，对下面所有数字生效。
- 趋势图是自写的 HTML 柱状图（没有引图表库）：一根纵轴、指标切换（营业额 / 到店人数 / 订座，不做双轴）、柱 ≤ 24px 宽、相邻 2px 缝、顶端 4px 圆角、从基线长出、悬停 / 键盘聚焦出提示、另有表格视图（图的无障碍替身）、颜色只用 `--chart-1` 这个 token。M6.6 起多了「按门店」折线和 CSV 导出，见第 40 节。
- 分店对比表：第一列（门店名）横向滚动时固定，375px 下整张表在卡片里左右滑；多个时区时门店名下标出时区；停业门店标「已停业」；末行品牌合计。
- 空状态（范围内什么都没有）、骨架屏（`Suspense`）、日期不合法的提示条、没有门店的空状态都有。金额一律 `Intl` 的 SGD（`format.number(x, "price")`）。

### 会员金额改为实收（§29 遗留，一并完成）
`getMemberHistory` 的金额不再是下单批次小计，而是**已付账单的实收**（含服务费和税），一次 `getPaidTotalsBySessions` 查完（原来每条预订查一次 `listOrders`）。没有已付账单（没入座、还没结账、免单关台）为 `null`，界面显示「—」。字段从 `orderedCents` 改名 `paidCents`，界面标签「已点金额」→「实收」，说明文案同步。依赖方向：reservation → billing（billing 不认识预订，不成环）。

### 测试
- 连库聚合测试（两家时区不同的门店：新加坡 UTC+8、东京 UTC+9；日界 15:59:59Z / 16:00:00Z，左端含、右端不含；同一瞬间在两地不同日）：`billing/stats.test.ts`、`reservation/stats.test.ts`、`qr-ordering/stats.test.ts`。
- 看板整体（`hq/_dashboard/dashboard.test.ts`，连库）：两店各项指标、无活动门店仍列出且比率为 null、多日零补齐、品牌合计 = 各店之和、逾期未标记；**非总部角色（分店经理 / 员工）调用数据函数被拒**；路径层的 `/hq` 403 由既有 `proxy.test.ts` / `policy.test.ts` 覆盖。
- 纯函数：`range.test.ts`、`compose.test.ts`、`lib/stats-window.test.ts`、`trend-chart.test.ts`（纵轴刻度）。M6.6 的测试见第 40 节。

### 尚未覆盖 / 已知限制
- 没有同比 / 环比。（趋势图「按门店」折线已在 M6.6 加上，见第 40 节。）
- 桌数是现在的；翻台率没有按时段（午市 / 晚市）拆分。
- 「今天」取品牌基准时区的自然日：零点到营业日结束之间看「今天」是空的，昨晚的数在「昨天」里。
- 人均消费的分子（按付款时刻）和分母（按开台时刻）在范围边缘有少量错位。
- 没有自动刷新（刷新页面或换范围取最新）。（CSV 导出已在 M6.6 加上，见第 40 节。）
- 总部登录态下的浏览器走查没有做（见 TASKS M5.2）；界面用假数据的预览页在 1024 / 1440 / 375 × 中英文看过。

## 31. 老板拍板落地（M5.0 已落地：D1、D8、D9、D10、D12、D16、D17、D19）

迁移 `0016_reservation_note_public_code`。逐项记录做了什么、没做什么、取的假设；原决定见文末「老板拍板记录」。

### D1 清台缓冲默认 10 分钟
- 代码默认值 `DEFAULT_BOOKING_RULES.turnoverMinutes = 10`，数据库列默认值也改成 10（迁移）。没存过规则的门店自动得到 10；经理已经存过的行不动（不做数据迁移）。
- 影响：每条预订的占桌比客人看到的用餐时间长 10 分钟（`end_at` 不变，B7）。预订入座的桌「超时」徽章因此比预订名义结束晚约 10 分钟才出现（见 D9）。
- 原来以 `DEFAULT_BOOKING_RULES` 展开、又隐含「无缓冲」的测试，setup 里都明确写成 `turnoverMinutes: 0`（它们测的不是缓冲）。

### D8 预订备注
- `reservations.note`（可空）+ 数据库 check 长度 ≤ 200；服务端 `noteField`：去首尾空白，空串变 null，超长抛 `ZodError`。食客订座页（一个 `<textarea>`，带计数）、员工代客订座、员工改信息共用。
- 幂等重放对比包含备注（同键不同备注 = `idempotency_conflict`）。
- 员工预订列表每行显示备注；看板：已订桌卡显示这条预订的备注，用餐中的桌卡显示入座预订的备注（`getStaffFloor` 按 `reservations.session_id` 找入座的预订，`FloorTable.seated`），入座面板也显示。备注是纯文本（React 转义），多行保留换行。
- 没做：散客开台的备注；食客点单的菜品备注（D21）。

### D9 延长用餐 + 超时徽章
- `qr-ordering` 的 `extendSession(branchId, sessionId, now?, minutes = 30)`：锁会话行，必须 `open`；新的结束 = `max(原结束, 现在) + 30 分钟`（客人超时很久时，点一次也是「从现在起再给 30 分钟」）；用 `branch-tables` 的 `extendBlockEnd`（锁桌台行 → 改占用区间，仍走排他约束）。撞上后面的预订 → `TableBookedError(startsAt)`，占用不变，看板提示「xx 在 hh:mm 有订座，不能延长」。从开台算起会超过 24 小时 → `StayTooLongError`，占用不变，提示先关台再重新开台（M10.2）。每次由员工点，不自动延长。
- 看板：预计结束已过的用餐桌卡显示红色「超时 N 分钟」徽章；用餐中的桌卡有「延长 30 分钟」按钮（乐观更新，失败回滚）。
- **修过一个坑**：`getFloor` 只读「与未来重叠」的占用，超时的占用（结束时间已过）读不到，徽章和按钮恰好在最需要时消失。现在 `getFloor` 对没读到占用的开台会话按 `blockId` 补取。测试 `an overtime stay still shows its expected end` 守着。
- 假设：预订入座的占用含清台缓冲，所以徽章约在客人名义结束后 10 分钟才出现。

### D10 有活会话的桌不能归档
- 不允许归档用餐中或待清台的桌：`setTableActiveGuarded`（`qr-ordering`）→ `TableHasLiveSessionError`（带 `dining` / `cleaning`）。`branch-tables` 不能 import `qr-ordering`，所以检查以 `beforeArchive` 钩子传进 `setTableActive`，在**锁住桌台行的同一事务里**执行：和同时进来的开台串行（开台先提交会被看到；归档先提交则开台随后因桌台已归档失败）。原始的 `setTableActive` 不带这层检查；app 的归档 action 用 guarded 版本。
- 用餐中本来就被「还有没结束的占用」挡住；新增的是待清台（占用已释放）。恢复不受影响。

### D12 员工代客订座 / 改预订信息
- 新建：`createReservationByStaff`（`createReservation` 的 `staff` 选项）：跳过限流、每号每天 / 未开始上限、最短提前量、最远天数、在线人数范围（员工口径，和改约一致）；起点仍必须是合规可订起点（营业时间、时段格）且不早于现在；同一套选桌（容量最小优先）和排他约束防撞单。幂等键由 server action 加 `staff:` 前缀，和食客的键各占命名空间；员工连点两次只订一条。可选确认信息的语言，通知照常入 outbox。回信丢了（M17）：界面把结果不明的那次记在 sessionStorage，再提交时把旧键（`previousKeys`）一起带上，服务端把这次的键和旧键都先回查：还作数的回 `already_booked`（带现在记的时间）、不再订；订上过但都已取消或记了未到店的回 `earlier_cancelled`，面板留着，再按一次才订（M18）。
- 改信息：`updateReservationDetails`（人数 / 姓名 / 电话 / 备注）：只有 `confirmed` 的可改（别的状态 `bad_state`）；人数变大而现桌坐不下 → **在同一时段里重新挑桌**（容量最小优先；先占新、再放旧，同一事务）；没有空桌 → `party_no_table`，整体不动，界面提示「取消后改订其他时间或减少人数」。姓名 / 电话变了 → 会员按新号码 upsert（旧号码的会员记录保留，那是历史）。**改信息不发通知**（改时间才发）。界面连同打开编辑面板时看到的值（`opened`）一起送，服务端只写改过的字段，旧平板不会盖掉别处刚改的内容；两边改同一个字段以后保存的为准。
- 页面：预订管理页「新增订座」面板（日期 → 人数 → 时间格 → 客人信息 → 确认语言）和每行菜单里的「修改信息」面板。
- 面板草稿（M21，`components/drafts.ts`）：两个面板填的内容记在本标签页的 `sessionStorage`，键带「员工 id : 门店 id」，换账号、换门店读不到。提交时登录过期被送去登录页，回来（或刷新后）面板自动打开、内容还在；修改面板只保留改过的格子，没动过的用现在的值。订上 / 存上、按「返回」或关掉面板就清掉（登录过期提示挂着时关面板除外，那只是为了去登录）。整个订座页按同一个键重新挂载，换账号后不会看到上一个人开着的面板。候位登记表单（M23）同一套做法；它的幂等编号跟着草稿存，回信丢了又刷新后原样再提交只登记一次。
- 假设 / 没做：改信息时不校验在线人数范围（`maxParty`）；不能把已入座 / 已完成的预订改信息；员工订座没有「强制超订」。

### D16 关台 / 结账前确认未出的单
- `listUnservedBatches(branchId, sessionId)`（`qr-ordering/kitchen.ts`）：这桌 `submitted`（厨房还没标已出）的批次，按下单先后，带行（多语言菜名快照、数量）。
- `floor/close`（带 `confirmUnserved`）：先检查未付款（原有规则不变），再在没带确认时检查未出单；有 → 返回 `unserved` 和列表，不关台。看板关台面板显示列表（每次下单的序号、时间、菜名 × 数量），「仍然关台」才真关。**普通员工关台时账一定已付清，所以这条路径实际上主要由经理强制关台（免单）触发。**
- `floor/pay`（带 `confirmUnserved`）：同样先返回列表（已经收过款的不再问，直接按已收款回）；结账面板里显示警告块和「收款并关台」按钮，确认后才付款。服务端强制（不信任界面），**检查在冻结账单之前**，未确认时账单保持未付。
- 没做：「已出」标记后又撤销时的竞态提示；批量标已出。

### D17 新单提示音
- `kitchen-board.tsx`：`takeNewTickets`（纯函数）用「已见过的票」集合判断，只对**页面打开之后才到**的票响（初次载入时已有的票、再次轮询到的老票不响）。默认开，开关存在本机 `localStorage`（`panda-tably:kitchen-sound`，`"off"` 才是关），每台设备各一份；声音用 Web Audio 合成两声「叮」，没有音频文件。
- 浏览器自动播放：`AudioContext` 在页面第一次点击 / 按键时创建、恢复；解锁前来的新单静默，页面上显示「点一下页面任意位置启用」的提示，点过后消失。
- 没做：不同新单类型不同声音；音量调节；弹窗通知；页面在后台标签页时的声音（浏览器可能不给播放）。

### D19 公开预订编号和确认页
- `reservations.public_code`：数据库默认值 `substr(replace(gen_random_uuid()::text,'-',''),1,24)`（24 位小写十六进制，约 90 位随机数；不含自增 id、门店、时间），NOT NULL + 唯一索引。写在数据库默认值里：任何写入路径都不会忘；迁移里 `ADD COLUMN … DEFAULT`（volatile 默认值逐行求值）给已有预订回填。
- 确认页 `/book/r/<code>`（`src/app/[locale]/book/r/[code]/page.tsx`）：`noindex, nofollow`；格式不对（不是 24 位十六进制）直接 404、不查库；不存在也是 404；按 IP 每分钟 60 次限流（进程内存，取不到 IP 就不限；被限显示提示页）；只显示食客自己填的（姓名、人数、备注）+ 时间 + 状态 + 门店名 / 地址 / 电话，**不含手机号、自增 id、桌号**。状态跟着预订走（门店取消后显示「已取消」）。刷新、以后从 WhatsApp 链接点进来都是它。
- 订座成功后 `router.replace('/book/r/<code>')`（按钮保持「订座中」直到页面切换）；原来的页面内成功状态删除。
- 通知模板 `reservation_confirmed` 参数多了 `publicCode` 和可选 `confirmUrl`（`APP_URL` 已配置时 = `<APP_URL>/book/r/<code>`，模板里才附链接；没配则不附）。**上线前要设置生产 `APP_URL`**（M5.5 起生产环境缺它进程直接起不来，见 §33）。
- 已知限制：未知编号返回的是 Next 默认 404 页（全站都没有自定义 `not-found`），页面状态码在流式渲染下是 200 还是 404 由 Next 决定，所以别依赖状态码做爬虫判断（`noindex` 才是保险）；限流是进程内的，多实例要换共享计数。

### 测试
- `reservation/m50.test.ts`（25 个，连库）：D1 默认值（代码 / 数据库列 / 无规则门店占桌长度 / 已存值不被覆盖）、D8（去空白、超长、数据库 check、幂等对比、列表和看板可见）、D12（绕过各类限制、仍需合规时间、选桌、幂等连点、20 个员工 / 食客并发抢最后一桌恰好 1 个成功、改信息各分支含并发）、D19（唯一性、通知载荷与 `APP_URL`、查询只暴露允许的字段、格式非法不查库、唯一索引）。
- `qr-ordering/service.test.ts`：`extendSession`（延长、超时后从现在算、被订座挡住不变、状态 / 跨店、并发）、`setTableActiveGuarded`（用餐 / 待清台被拒、清台后可归档、和开台竞争）、超时用餐在看板上仍有预计结束。
- `api/branch/[branchId]/floor/[op]/route.test.ts`：D16（关台 / 结账返回列表、确认后才执行、空桌 / 已出不拦、跨店不泄露）。`qr-ordering/kitchen-types.test.ts`：`takeNewTickets`、`parseSoundPref`。通知模板 / webhook / 订座页 action 测试对应更新。

## 32. UI 约定与走查清单（M5.3 已落地）

M5.3 是一轮全站打磨，没有改版。这一节记下以后新增页面要守的约定，以及怎么复查。

### 约定

- **点击区域**：食客页（`/book/**`、`/t/**`）所有可点元素至少 44px 高、44px 宽（按钮 `h-11` / `size-11`，语言切换传 `touch`）。员工的现场页、总部菜单、桌台设置和共用的 `SaveBar` 也是 44px（M10），由 `e2e/a11y.spec.ts` 把关；其余后台设置页可以 `h-9` / `h-10`。
- **文案变长要能折行**：按钮默认 `whitespace-nowrap`，所以放在窄处（桌卡、页头右侧、表单底部）的按钮要么放在 `flex-wrap` 容器里（`PageHeader` 的 actions、表单底部按钮行已是），要么写成 `h-auto min-h-N whitespace-normal`（桌卡操作按钮 `actionButton`、404 / 403 页的按钮）。页标题不再 `truncate`，改为换行（`[overflow-wrap:anywhere]`）；只有列表里的单行名称（会员名、菜名、侧栏门店名）保留省略号，并带 `title` 看全文。
- **品牌名不换行**：食客页头的 `Panda Tably` 带 `whitespace-nowrap`。
- **日期条**：7 天等分铺开只在 `lg` 以上；平板竖屏和手机一样横向滑动，否则「明天 / Tomorrow」放不下。
- **加载**：每个页面都是「静态外壳 + `<Suspense fallback={骨架}>`」，骨架形状对应真实内容；登录页表单也有骨架。项目没有 `loading.tsx`（`cacheComponents` 下用 Suspense 更细）。
- **出错 / 不存在**：后台 `(staff)/error.tsx`、`(staff)/not-found.tsx`（侧栏照常显示）；食客页 `book/error.tsx`、`t/error.tsx`、`book/not-found.tsx`（页头照常显示）；兜底 `[locale]/not-found.tsx`。proxy 把所有地址改写进 `[locale]`，没有路由匹配的地址（如 `/foo`）由 `[locale]/[...rest]/page.tsx` 调 `notFound()` 接住，否则会落到 Next 自带的英文 404。`/book/r/<不存在的编号>` 现在显示订座区的 404（中英文，保留页头，按钮回到订座）。
- **颜色**：只用 token。ESLint 规则拦类名里的色值和调色板色；另用 grep 复查过 `src/**/*.{ts,tsx}`（`components/ui` 除外）没有 `#hex` / `rgb()` / `hsl()` / `oklch()` 字面量。

### 怎么复查（伪语种）

1. 写一个脚本，把 `messages/en.json` 里每条文案的文字部分拉长（短词约 2 倍、长句约 1.45 倍，加重音符号，外面套 `[...]`，ICU 占位符和 plural 结构不动；解析 / 回写用 `@formatjs/icu-messageformat-parser`，它是 next-intl 的间接依赖，在 `node_modules/.pnpm` 里），写成 `messages/en-XA.json`。
2. 临时把 `"en-XA"` 加进 `routing.locales`，`next build` 时临时打开 `typescript.ignoreBuildErrors`（`Record<Locale, …>` 等处会因多出的语种报类型错误；`reservation-forms` 的 `new.languages.<locale>` 还要补一个 `en-XA` 键）。构建完立即还原，并删掉 `en-XA.json`。**这些改动不提交。**
3. `pnpm start`，把 `NEXT_LOCALE` cookie 设成 `en-XA`，逐页看，或用脚本在 375 / 768 / 1024 / 1440 宽度下检查：横向溢出、内容撑出盒子、省略号、触控尺寸 < 44px、可聚焦元素没有名字或没有聚焦样式。
4. 生产配置禁止被 iframe 嵌入（`X-Frame-Options: DENY`、`frame-ancestors 'none'`），用 iframe 做多宽度扫描时构建要临时放开成同源；同样构建完立即还原。
5. 需要总部页面而没有总部登录态时：临时建一个预览路由，用假数据渲染同一批组件（`buildDashboard`、`MemberList`、`MenuBoard`、`BranchForm`、`ItemEditor` 等），看完删除。真实的 `/hq/**` 页面没有被走查过。

永久的守门测试在 `src/i18n/messages.test.ts`：各语种键一致；同一个键的占位符（`{count}`、`<call>`）一致；没有空字符串。

### M5.3 改了什么

见 `TASKS.md` 的 M5.3 条目（按页面列出）。删除了 M5.1 留下的临时预览路由 `m51-preview`（打包进了生产构建，没有任何地方引用）。首页 `/` 去掉了开发期的「Scaffold ready · N languages」一行。

## 33. 部署准备与运维（M5.5 已落地）

目标：能装进一台自托管的 Docker 主机并跑起来；**本期没有真的部署，也没有对任何外部服务发过请求**。操作步骤在 `README.md`，这里记设计取舍。

**环境变量**（`src/lib/env.ts`，Zod，唯一入口）
- `getEnv()` 校验全部变量，缺失 / 非法时抛 `EnvError`，信息列出每个变量名（只给「未设置」或规则提示，**不回显取值**）。每次调用重新解析（十几个字段，开销可忽略），所以测试里 `vi.stubEnv` 立刻生效。
- 启动即校验：`src/instrumentation.ts` 的 `register()`（Next 服务）和 `scripts/worker.mts`（先校验再加载数据库模块）；`@/lib/db` 建连接池时也走它。空串当作未设置。
- 变量：`DATABASE_URL`（必填）；`APP_URL`（**生产必填**，生产要求 https，本机 `http://localhost` 例外；`next build` 阶段跳过该检查，所以镜像构建不需要运行时变量）；`WHATSAPP_ACCESS_TOKEN` + `WHATSAPP_PHONE_NUMBER_ID`（必须成对，启用真实发送）、`WHATSAPP_API_VERSION`（默认 v27.0）、`WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED` / `_RESCHEDULED` / `_CANCELLED`（M6.1，Meta 模板名，可选）、`WHATSAPP_LANGUAGE_EN` / `_ZH`（M6.1，默认 en / zh_CN）、`WHATSAPP_APP_SECRET` / `WHATSAPP_VERIFY_TOKEN` / `WHATSAPP_WEBHOOK_SECRET`（各 ≥16 字符）；`WORKER_POLL_INTERVAL_MS`（默认 5000）、`WORKER_BATCH_SIZE`（默认 20）。`TEST_DATABASE_URL` 只给 vitest，不在应用的校验里。`POSTGRES_PASSWORD` 只给 `compose.prod.yaml`。
- 没有 `NEXT_PUBLIC_` 变量；`src/` 里 `process.env` 只在 `src/lib/env.ts`、`src/instrumentation.ts`（`NEXT_RUNTIME`）、`src/modules/auth/service.ts`（`NODE_ENV` 决定 cookie `Secure`）、`src/app/[locale]/dev/tokens/page.tsx`（`NODE_ENV`）和测试库初始化（`TEST_DATABASE_URL`）里出现，客户端组件一处也没有；构建产物 `.next/static` 里搜不到任何变量名或密钥。**一个坑**：`next build` 会把加载到的 `.env` 拷进 `.next/standalone/`（里面有密钥）；Docker 构建靠 `.dockerignore` 排除并在构建阶段 `rm -f` 兜底，非 Docker 部署必须手动删（README 已写）。
- 会话没有签名密钥：cookie 里是随机 token，库里只存 SHA-256（§11），所以不需要 `SESSION_SECRET` 之类的变量。

**通知 worker**（`src/modules/notifications/worker.ts` + `scripts/worker.mts`，`pnpm worker`）
- `runWorker`：循环 `processDueNotifications({ adapter, limit })`；满一批立刻再取，否则等 `intervalMs`；批处理抛错（库连不上）记日志、等待翻倍（封顶 1 分钟）、继续；`AbortSignal` 触发后发完正在发的那一条就返回，不再领新的（M21 起；原来是发完整批，慢的时候会超过容器的停机时限被强杀）。重试的退避从这一条失败的时刻算起，不从这批开始算。脚本里 `SIGTERM` / `SIGINT` 触发中止，然后 `pool.end()`。重试、退避、dead 仍由 `processDueNotifications` 按行处理（§20），worker 不重复实现。可多开（`SKIP LOCKED`）。
- 适配器：配了 `WHATSAPP_ACCESS_TOKEN` + `WHATSAPP_PHONE_NUMBER_ID` 用 `createCloudApiAdapter`（`whatsapp-cloud.ts`），否则 `logAdapter`。**M6.1 起发的是 Meta 审核过的模板消息，不再发纯文本**；哪类通知没配模板名，那类只记日志、不发。模板配置、参数顺序、错误分类见 §36。**从未对真实服务调用过**：要真正送达，还需要老板 / 运营先在 Meta 后台申请并通过模板（README「怎么申请 WhatsApp 模板」）。
- 确认通知带 `<APP_URL>/book/r/<编号>`（D19，入队时由 `APP_URL` 决定）；**改期通知也带了**（`reservation_rescheduled.confirmUrl`），取消通知不带（页面只会显示「已取消」）。
- 已知限制：Cloud API 没有幂等键，worker 恰好崩在「已发出、未提交」之间会重发一次；没有 dead 重发界面；没有定时清理过期会话 / 已发送行。

**WhatsApp 入站回调**（`webhook.ts`，路由 `POST|GET /api/notifications/whatsapp/status`）
- 请求带 `X-Hub-Signature-256` → 用 `WHATSAPP_APP_SECRET` 对**原始请求体字节**做 HMAC-SHA256，常数时间比较（长度 / 格式不对一律 false，不抛错）；没配应用密钥 → 503；签名不对就是 401，**不会退回去用共享密钥放行**。没带签名头 → 沿用 `x-webhook-secret` + `WHATSAPP_WEBHOOK_SECRET`。两种密钥都没配 → 503（读请求体之前）。
- 请求体先按 64KB 封顶读取（`readBodyCapped`：先看 `Content-Length`，撒谎或没有就边读边数），超出 413。载荷认两种：自建 `{ events }` 和 Meta 的 `entry[].changes[].value.statuses[]`（不认识的状态、只有客人消息的回调都忽略并回 200，免得 Meta 反复重发）。
- GET 握手：`hub.mode=subscribe` 且 `hub.verify_token` 对上 `WHATSAPP_VERIFY_TOKEN` → 原样返回 `hub.challenge`（text/plain）；没配 503，不对 403。
- 与 §20 的差异：§20 写的「请求头 `x-webhook-secret` 必须…先验密钥再读请求体」已被本节取代——验签需要原始请求体，所以改为「先限量读体，再验证」。

**生产构建**
- `next.config.ts`：`output: "standalone"`；`poweredByHeader: false`；所有路径带 `X-Content-Type-Options`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy`、HSTS；**生产模式**才加 CSP（`default-src 'self'`、脚本 / 样式 `'unsafe-inline'`、`img-src 'self' data: blob: https:`、`connect-src 'self'`、`frame-ancestors 'none'`、`object-src 'none'`、`base-uri` / `form-action 'self'`）。没用 nonce：nonce 要求所有页面动态渲染，和 `cacheComponents` 的静态外壳冲突，代价是允许内联脚本（Next 的水合脚本是内联的）；`img-src https:` 是因为菜品图片地址由总部填任意 https 域名。
- `X-Robots-Tag: noindex, nofollow`：`/hq`、`/branch`、`/login`、`/forbidden`、`/t`、`/book/r`、`/api`；`src/app/robots.ts` 同样禁止抓取。
- `GET /api/health`：`connection()` 保证动态；`select 1`（3 秒超时），200 `{"status":"ok"}` 或 503 `{"status":"error"}`，不带版本和错误详情（详情只进日志）。
- `pnpm db:seed`（`scripts/seed.mts`）：`NODE_ENV=production` 默认拒绝，显式 `--allow-production` 才跑并打警告（seed 会把演示账号密码重置成公开测试密码）。生产第一个管理员用 `pnpm staff:create`（`scripts/create-staff.mts`，密码只读环境变量，不打印）：目前没有员工管理界面，这是唯一途径。
- 迁移：`pnpm db:migrate`（`scripts/migrate.mts`：和 drizzle-kit 同一个迁移器、同一张记录表，但失败时会写明原因；自己连库，不受应用连接池的超时限制），每次部署先迁移再启动新代码；`compose.prod.yaml` 的 `migrate` 一次性服务在 app / worker 之前跑完。
- 容器：`Dockerfile` 多阶段（deps → build → `tools` / `app`）。`app` 是 standalone 产物，非 root，`HEALTHCHECK` 打 `/api/health`；`tools` 带完整依赖和源码，用于迁移、worker、建管理员。`compose.prod.yaml`：db + migrate + app（仅 `127.0.0.1:3000`）+ worker（`stop_grace_period: 60s`），数据库不对外发布。`.dockerignore` 排除 `.env*`，密钥绝不进镜像。

**测试隔离修复**：`webhook.test.ts` 曾偶发 `updated: 0`。原因：订座页 / 创建预订的测试清理时按**收件人号码**整行删 outbox（`+6591234567`），而 webhook 测试的行也用这个号码，并行跑全量时被别的文件删掉。现在 webhook 测试用只有它自己使用的号码（worker 测试同理，另外一律用 `dedupeKeyPrefix` 限定处理范围）。连跑 5 次全量无失败。

**测试**：`env.test.ts`（缺失 / 非法 / 不回显取值 / 生产 APP_URL / build 阶段跳过 / WhatsApp 成对）、webhook（验签各种坏输入、签名头与共享密钥互不替代、GET 握手、封顶读取、Meta 载荷）、路由（503 / 401 / 413 / 200 / 握手）、`whatsapp-cloud.test.ts`（请求格式、错误分类、不泄露令牌）、`worker.test.ts`（连库：积压排空不睡觉、中止即停、批处理报错后继续、失败走退避不空转、永久失败进 dead）、`/api/health`（200 / 503 不泄露）。

**尚未覆盖 / 老板要提供**：域名与 HTTPS 反向代理；WhatsApp Business 账号、访问令牌、模板审核（M6.1 已把适配器改成发模板，等审核通过后把模板名填进环境变量）；托管主机选择；数据库备份（已有 `pnpm backup` 脚本和演练，见 §38；自动定时和异地复制要老板配置）；Docker 镜像本期没有实际构建；真实服务器上的端到端验证；多实例时进程内限流各算各的。

## 34. 端到端冒烟（M5.4 已落地）

`pnpm e2e`（Playwright，Chromium）。和 `pnpm check` 完全分开：vitest 只收 `src/**/*.test.ts`，用例在 `e2e/*.spec.ts`；ESLint / tsc 照常检查 `e2e/`、`playwright.config.ts`、`scripts/e2e-prepare.mts`。

### 怎么跑起来的
1. **`e2e/global-setup.ts`**：删掉并重建专用库 `panda_tably_e2e`（连接串默认 `postgres://panda:panda@localhost:5433/panda_tably_e2e`，可用 `E2E_DATABASE_URL` 覆盖；库名不是 `panda_tably_e2e` 一律拒绝，开发库和测试库碰不到）。再用 `tsx` 跑 `scripts/e2e-prepare.mts`：迁移到最新 → 种子（门店、桌台、税费、菜单；**不调 `seedStaff`**，库里没有带公开密码的演示账号）→ 用 auth 模块的 `createStaff` 建三个 e2e 员工（中文经理、英文经理、总部管理员）。密码是 `randomBytes` 现场生成的，只放在环境变量里传给子进程和 worker，不写文件、不打印。
2. **`webServer`（挂在 `setup` 项目上，项目级 webServer 在 globalSetup 之后才启动）**：`pnpm build && pnpm exec next start -p 3200`，环境变量 `DATABASE_URL` 指向 e2e 库、`APP_URL=http://localhost:3200`（生产启动要求 `APP_URL`，§33）。跑的是**生产构建**。`E2E_SKIP_BUILD=1` 沿用上一次的 `.next`，只改用例时用。`next.config` 是 `output: standalone`，`next start` 会打一条警告，但服务的是同一份构建。
3. **`e2e/auth.setup.ts`**：三个账号都从**真实登录页**登录，会话 cookie 存成 `e2e-results/.auth/*.json`（storageState）。目录被 gitignore，`e2e/global-teardown.ts` 跑完就删。
4. 用例：`e2e/smoke.spec.ts`（中英各一遍同一份流程，文案取自 `messages/*.json`，所以两种语言共用代码）、`e2e/hq.spec.ts`（总部管理员打开 `/hq`、`/hq/branches`、`/hq/menu`、`/hq/members` 都是 200 且有标题；分店经理访问 `/hq` 是 403）。单 worker 串行：它们共用同一家门店的同一批桌台。定位全是 role / label / 文案，没有 sleep；看板和食客页的 4 秒轮询靠 `expect` 自动重试。

### 覆盖的流程（每种语言）
食客手机尺寸（Pixel 7）打开 `/book/chinatown` 订座（免注册）→ 跳转到 `/book/r/<编号>`；员工在订座列表看到这条、点「入座」；桌态看板这桌是「用餐中」；食客扫桌贴 `/t/<token>` 点单（薏米水 ×2、海南鸡饭选白切 + 卤蛋）→ 发送到厨房；厨房出单列表出现这张票，点「已出」，食客「已点」里状态变「已上菜」；结账面板核对金额（见下）→ 现金付款 → 桌变「待清台」；点「清台」→ 桌回到「空桌」，食客点单页提示桌已关，订座列表里这条是「已完成」。

**金额（用种子价格手算，断言精确字符串）**：小计 $13.00（薏米水 2 × $2.50 + 海南鸡饭 $6.80 + 卤蛋 $1.20）→ Service Charge (10%) $1.30 → GST (9%) 加在 $14.30 上 = $1.287，四舍五入 $1.29 → 合计 $15.59。中英文界面都是这几个字符串。

### 为了「任何时候跑都一样」做的取舍
- 订座规则默认最短提前 1 小时，而入座最早只能提前 1 小时，所以默认规则下「订了马上入座」只有恰好踩在边界上才行。e2e 库把门店 chinatown 改成全周 00:00–23:59 营业、提前量 0、每 5 分钟一格、用餐 15 分钟、无清台缓冲；用例选第 3 个时间格（避开「点确认时这一格已经过去」）。所以 **e2e 不验证默认订座规则**，那部分归 `reservation/*.test.ts`。
- **并行**：`pnpm e2e:fast` 构建一次，再把全部用例分 3 份同时跑；`E2E_SLOT=N` 让每份用自己的端口（3200+N）、数据库（`panda_tably_e2e_N`）和输出目录。用例和 `pnpm e2e` 完全相同。
- **真机引擎和尺寸**（M8.4）：`e2e/devices.spec.ts` 只在三个设备项目里跑——`iphone`、`ipad`（WebKit）和 `android`（Chromium）；其余用例仍只跑桌面 Chromium。WebKit 不在 `http://localhost` 上保存 Secure cookie，所以设备项目经过 `e2e/https.ts`（测试时临时生成证书的本机转发）。模拟不能代替真机：声音、屏幕键盘、真 Safari 的模糊效果要真机确认。
- **先开台再扫码**：`openTable` 会等数据库里真的开了台才返回。桌卡是先变色、服务器后确认，慢机器上客人页会抢跑。
- **GitHub 自动测试**（`.github/workflows/ci.yml`）：推送到 main 和每个 PR 都跑 `pnpm check` 和 3 片 e2e；失败时保留 7 天报告。e2e 跑在 Playwright 官方镜像里（浏览器和字体都在镜像内，不走 apt），镜像版本必须和 `package.json` 的 Playwright 一致，不一致时任务会直接报错；数据库是任务自带的 Postgres 服务。不需要任何仓库密钥。
- 和时钟无关：`scripts/e2e-prepare.mts` 按当前 UTC 时间把测试门店放在「现在约上午 10 点」的固定偏移时区（`Etc/GMT±N`，只改 e2e 库；界面里新建的那家由 `setup.spec` 直接改库），任何时刻跑，当天都有足够的订座时间格。
- 桌号不写死：从订座列表读出系统分配的桌，再从 e2e 库读该桌的二维码 token（`e2e/db.ts`）。二维码本身是图片，真人用手机扫；测试里读库等价于「扫了码」。

### 跑出来的真 bug
- **厨房页第一下点「已出」会落空**（`kitchen-board.tsx`）：页面在 `pointerdown` 时解锁提示音，「点一下页面启用提示音」那行提示随即消失、下面的内容整体上移，按钮从指针下面跑掉，按下和抬起不在同一个按钮上，点击丢失。平板上也一样。改成监听 `click`（抬起之后再解锁，`click` 同样算浏览器认可的用户操作）。用例里只点一下，这个回归会被它抓住。

### 没覆盖
真手机和真实 WhatsApp、通知 worker（通知只入了发件箱）、桌台设置 / 二维码打印页、改约 / 取消 / 未到店、多人同桌并发加菜（连库测试里有）、Firefox / WebKit、`node .next/standalone/server.js` 这种和 Dockerfile 一模一样的启动方式（e2e 用 `next start`）。

---

## 35. 界面改版（2026-12-18，Gemini 改了前端后同步）

不是新里程碑，是把改版后的实际做法记下来，免得文档和代码漂移。改动在 `src/components/`、`globals.css`、各模块的 `components/` 和 `messages/`；没有改业务逻辑、数据库和模块边界。

- **品牌标识** `components/brand-mark.tsx`（班兰绿底 + 熊猫耳和餐碗轮廓，只用语义 token），用在后台侧栏、食客页页头、登录页。
- **明 / 暗主题** `components/theme-toggle.tsx`：在 `<html>` 上加减 `dark` 类；选择存 `localStorage`，没存过就跟随系统 `prefers-color-scheme`，系统变了也跟着变；隐私模式读写失败时忽略。`tokens.test.ts` 同时校验亮色和暗色两套 token 的文字 / 背景对比度（WCAG AA ≥ 4.5:1）。
- **登录页**：左右两栏（品牌介绍 + 表单），手机上只剩表单。密码框带「显示密码」按钮，它的无障碍名字里也含「Password」，所以按标签找密码框要用 `exact: true`（e2e 的登录步骤已改）。
- **订座流程**（已被 §42 的两步流程取代）`reservation/components/booking-flow.tsx`：当时改成三步——① 人数和日期 → ② 选时间（有餐段筛选，选中即进入第 3 步）→ ③ 填资料。步骤条上已走过的步骤可点回去。e2e 冒烟按这个流程写（点「下一步 · 选时间」，再从时间列表 `listbox` 里选）。
- **员工后台**：侧栏顶部是门店 / 总部切换，下面有 `⌘K` 快速跳转（`staff-shell/command-palette.tsx`）；手机上侧栏变成底部标签栏。
- **总部看板**：营业额是唯一的大数字（深绿色大卡），其余指标是小卡片；指标含义和口径没变（见第 30 节）。
- **动效**：`fade-up`、`pop-bump` 两个关键帧（`subtle-float` 已在 M7.7 删除），都放在 `prefers-reduced-motion` 的例外里，用户选了减少动效就不播放。
- **字体**：`--font-display`（衬线）只用在个别大标题上，正文仍是 `--font-sans`。

## 36. WhatsApp 模板消息（M6.1 已落地，D23）

**为什么改**：商家主动发给「24 小时内没给商家发过消息」的客人，Meta 只允许发事先审核通过的模板消息；纯文本会被拒（错误码 131047），原来的适配器会让所有通知进 `dead`。`createCloudApiAdapter`（`src/modules/notifications/whatsapp-cloud.ts`）现在**只发 `type: "template"`**，代码里没有任何发 `type: "text"` 的路径（测试覆盖）。

**请求形状**（形状来自 Meta 官方文档，没有对真实服务发过请求）：`POST https://graph.facebook.com/<WHATSAPP_API_VERSION>/<WHATSAPP_PHONE_NUMBER_ID>/messages`，`Authorization: Bearer <令牌>`，正文 `{ messaging_product: "whatsapp", recipient_type: "individual", to: "<不带 + 的号码>", type: "template", template: { name, language: { code }, components: [{ type: "body", parameters: [{ type: "text", text }, …] }] } }`。没有变量的模板不带 `components`。

**配置**（`src/lib/env.ts` 校验，`scripts/worker.mts` 启动时读取）
- 每类通知一个模板名：`WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED` / `_RESCHEDULED` / `_CANCELLED`（小写字母、数字、下划线，可选）。`worker.ts` 里的 `TEMPLATE_ENV_KEYS` 是「通知类型 → 环境变量」对照表，类型是 `satisfies Record<TemplateName, keyof Env>`：以后新增通知类型，不在 env.ts 加变量就过不了类型检查。
- 语种映射：预订语种 → Meta 语言代码，默认 `en → en`、`zh → zh_CN`，可用 `WHATSAPP_LANGUAGE_EN` / `WHATSAPP_LANGUAGE_ZH` 改（例如 `en_GB`、`zh_HK`）。**取舍**：只做到「按语种」覆盖，没有做「按通知类型 × 语种」六个变量——Meta 的模型本来就是「同一个模板名下提交多个语言版本」，三个模板名 + 两个语种代码足够；同一个名字必须同时提交 en 和 zh_CN 两个版本，缺哪个版本，那个语种的客人就会收到 132001（模板不存在）进 `dead`。库里存着已下线语种时回落 `en`。
- 配了订座确认或改期模板，就必须设置 `APP_URL`（env 校验，否则起不来）：这两个模板的最后一个变量是订座链接。取消模板没有链接。

**没配模板名的通知类型**：不发。适配器对它走日志适配器的行为（只打一行带手机号后 4 位的日志、不含正文，通知标为已处理，`provider_message_id` 是 `log-<uuid>`），**绝不退回发纯文本**。worker 启动时打印一行：`[worker] 以下通知类型没配 WhatsApp 模板名，只记日志、不会发出：…`（`selectAdapter` 返回的 `unsendable` 列表；全配好打印「所有通知类型都已配置」；没有凭据时沿用「只会记录日志」）。**注意**：这样标成 `sent` 的行不会补发——先配好模板再放开订座，或者接受这段时间的通知只有日志。

**正文变量 `templateBodyParams`**（`templates.ts`，顺序 = Meta 模板里 `{{1}}…` 的顺序，改顺序就要重新提交模板；README 有参数表）：确认 / 改期 = 客人姓名、门店名、日期时间（按门店时区和语种格式化）、人数、订座链接；取消 = 客人姓名、门店名、原定日期时间。每个变量压成单行（Meta 不接受换行 / 制表符 / 连续多个空格）、截到 1024 字符、清空了用 `-` 占位。订座链接缺失（入队那一刻没设置 `APP_URL`）时变量为 `""`，Cloud API 适配器直接按永久失败处理（`dead`，原因写明），不拿去撞 Meta 的 132000。日志适配器不受影响。

**错误分类**（`whatsapp-cloud.ts` 的 `CODE_CLASS`，按 Graph API 返回的 `error.code`；没列出的码按 HTTP 状态兜底）

| 类别 | 例子（code / HTTP） | 处理 |
|---|---|---|
| 模板不存在 / 未批准 / 语言不对 / 变量个数或格式不对 / 被暂停 | 132001、132000、132012、132005、132007、132015、132016 | 永久（dead） |
| 超出 24 小时窗口 | 131047、131051 | 永久（模板消息不该碰到，碰到说明请求有问题） |
| 号码无效 / 没有 WhatsApp / 就是发送号 / 测试号白名单外 | 131026、131021、131030、131009 | 永久 |
| 其余 4xx（参数不合法等） | 如 100 | 永久 |
| 限流 | 130429、131056、131048、80007、80008、4、17、613；HTTP 429 | 可重试（退避） |
| 令牌 / 权限 | 190、0、10、131005；HTTP 401 / 403 | 可重试（换上新令牌后会好；5 次用尽仍失败才 dead） |
| 服务端故障 | 131000、131016、131057、2；HTTP 408 / 5xx；网络错误 / 超时 | 可重试 |

`last_error` 形如 `WhatsApp template missing / not approved / parameters mismatch (HTTP 404, code 132001, template tably_reservation_confirmed/zh_CN): <Meta 的说明>`。Meta 的说明先清洗再写入：去掉访问令牌、收件人号码和任何 7 位以上的数字串，截到 200 字；网络错误只留错误类型（`WhatsApp network error: TypeError`）。

**取舍与限制**
- 「模板未批准」记为永久失败（D23 要求被拒进 `dead` 并写原因）。代价：模板还在审核期间产生的通知会进 `dead`，通过后不会自动补发（目前没有重发 dead 的界面）。所以**先等模板通过、再填环境变量、再重启 worker**。
- 订座链接放在正文变量里，没有做成「URL 按钮」。按钮要另一套组件（`type: "button"`、`sub_type: "url"`），需要时再加。
- 至少一次投递的行为不变（Cloud API 没有幂等键，见 §20）。
- 模板被 Meta 重新归类成「营销」类时费用和频次限制会变；README 里的建议正文已尽量写成纯事务性内容。

**测试**：`whatsapp-cloud.test.ts`（注入 fetch：每类通知的请求体、中英语种映射与覆盖、没有 `text` 字段、没配模板只记日志不发请求、无变量模板不带 components、缺链接永久失败、各错误类别的永久 / 可重试、非 JSON 与网络错误、`last_error` 不含令牌 / 号码）、`worker.test.ts`（`selectAdapter` 的 `unsendable` 与模板名传到请求里）、`env.test.ts`（模板名 / 语言代码校验、缺 `APP_URL`）。

## 37. 员工账号管理（M6.2 已落地，D22）

以前只能用 `pnpm staff:create` 建号、改库停号。现在后台有界面：总部 `/hq/staff`（总部管理员），门店 `/branch/<id>/settings/staff`（本店分店经理 + 总部管理员）。命令行保留，用于生产环境建**第一个**总部管理员。没有改表结构（`staff_users.is_active` 早就有，`setStaffActive` 的老函数还在，只有测试在用）。

### 谁能管谁（唯一规则 `canManageStaff`，在 `auth/policy.ts`）

| 操作者 | 能管的账号 |
|---|---|
| 总部管理员 | 所有人（包括别的总部管理员） |
| 分店经理 | 只有**本店**的 `branch_staff`；不能碰经理、总部管理员、别店的人，也不能碰自己 |
| 分店员工 / 未登录 / 查不到的账号 | 谁都不能管，列表为空 |

- 新建：目标（角色 + 门店）要在管辖内。修改：**改前、改后**都要在管辖内，所以分店经理伪造表单（把员工升成经理 / 总部管理员、转到别店）一律被拒，库里不变。
- 不能停用或降级自己（改自己的角色 / 门店也算降级）；改自己的姓名、语种可以。
- 不能让品牌里一个启用的总部管理员都不剩：停用或降级总部管理员前，数「除他之外还有几个启用的总部管理员」，为 0 就拒绝（`last_admin`）。现在操作者必须是启用中的，停用的人先得 `forbidden`，这条只是兜底。
- 邮箱品牌内唯一（`ON CONFLICT DO NOTHING`，小写、去首尾空格后比较），重复返回 `email_taken`，界面显示在邮箱字段下。建号时邮箱首尾空格会被容忍（和登录一致）。邮箱建好后不能改。
- 停用 = 删除该员工所有会话（同一个事务）；启用后要重新登录，原密码仍有效。重置密码 = 管理员输入新密码（10–128 位，不发邮件、看不到旧密码），同样删除该员工所有会话；管理员可以重置自己的密码（自己也会被踢下线，需重新登录）。

### 并发

所有改账号的操作先在事务里取一把 advisory 锁（`pg_advisory_xact_lock`，全品牌一把，员工账号改动很少），拿到锁后才读操作者和目标。「数还剩几个管理员」因此不会被同时进行的另一次停用 / 降级看漏：两个管理员同时各停用对方，恰好一个成功。操作者的角色、门店、品牌每次从数据库重读，只信传进来的 `id`：被降级的人手里过期的旧对象不会沿用旧权限；查操作者时要求启用中，请求进行中被停用的人什么都做不了。编辑面板保存时带上打开时的姓名 / 角色 / 门店 / 语言，一条带条件的 `UPDATE` 判断，别人改过就返回 `changed`，面板里填的内容保留、可以载入最新内容；登录时间不算改动（M11）。哈希密码（scrypt，慢）在拿锁之前算好，锁里只做几条 SQL。

### 分层

- `auth/staff-admin.ts`：`listStaff` / `createStaffAccount` / `updateStaffAccount` / `setStaffAccountActive` / `resetStaffPassword`，返回 `{ ok }` 或错误码（`forbidden` / `not_found` / `self` / `last_admin` / `email_taken` / `branch_not_found` / `changed` / `invalid`），不返回、不记录密码和哈希。门店名通过 branches 模块的 `listBranches` 取，没有跨表读。
- `auth/staff-actions.ts`（`"use server"`）：每个 action 先 `requireRole("branch_manager")` 再调 service；入参当作不可信数据，由 service 的 zod 校验。门店页的 `requireBranchAccess(id)` 在页面里查；action 不信任页面传来的门店，是否「本店」由 service 按操作者最新数据判断。
- 界面 `auth/components/`：`staff-accounts.tsx`（服务端，取数 + 算出哪些角色可建）、`staff-manager.tsx`（列表、行菜单、面板状态）、`staff-panels.tsx`（新建 / 编辑、重置密码、停用 / 启用确认三种面板）。列表里没有操作权限的行（分店经理看自己和别的经理）不显示菜单；自己的行没有「停用」。

### 界面约定

沿用 §32 / §35：后台风格、只用 token；行 = 头像 + 姓名 / 邮箱 + 角色 / 门店 / 状态徽章 + 最近登录 + `…` 菜单；窄屏徽章折行、最近登录挪到徽章下面；操作都在右侧面板（Sheet）里，停用要确认；空 / 加载（骨架）/ 出错（后台 `error.tsx`）都有。密码框带「显示字符」开关（无障碍名字不含 Password，避免和 e2e 里 `getByLabel("Password")` 重叠）。新账号的语言默认跟当前界面一致。

### 测试

`auth/staff-admin.test.ts`（连库）：权限矩阵（总部管理员 / 本店经理 / 别店经理 / 分店员工 / 未登录；新建、修改、停用、重置密码、列表）、分店经理伪造角色或门店、列表按操作者过滤、返回值不含密码和哈希、重复邮箱（大小写 / 首尾空格）、非法输入、自我保护、最后一个管理员（含过期的操作者对象）、已停用的管理员不算数、两个管理员同时互相停用 / 互相降级 / 三人环形停用（去掉锁这两个并发用例会失败，已验证）、停用踢会话并拦住登录、重置密码踢会话且新旧密码行为正确、管理员重置自己的密码。「最后一个管理员」按品牌数，而其他测试文件会同时建 / 删品牌 1 的管理员，所以这类用例用独立品牌 9001 直接插行，service 从操作者账号里读品牌。e2e 加了：总部管理员打开 `/hq/staff`、分店经理访问它得 403、分店经理打开本店员工页。

### 没覆盖

员工自己改密码 / 找回密码（D22 决定不做）；改邮箱；操作审计日志（谁在什么时候停用了谁）；真实浏览器里的多人并发操作（并发只在 service 层测）。

## 38. Windows 部署包与备份恢复（M6.4 / M6.5 已落地，D26）

操作步骤在 `deploy/windows/README.md` 和 `README.md`「备份与恢复演练」，这里记设计取舍和验证边界。

**Windows 部署包**（`deploy/windows/`，PowerShell 5.1 / 7 都能跑，用 UTF-8 带 BOM 保存，否则 5.1 把中文读成乱码）
- 两个 NSSM 服务：`PandaTablyWeb`（`node --env-file=… .next\standalone\server.js`，工作目录是 standalone 目录）和 `PandaTablyWorker`（`node --env-file=… --import tsx scripts\worker.mts`，即 `pnpm worker` 的等价命令，Docker `tools` 镜像也是这么跑的）。
- **密钥不进 NSSM / 注册表**：服务级环境变量只放不涉密的 `NODE_ENV`、`NEXT_TELEMETRY_DISABLED`、`PORT`、`HOSTNAME=0.0.0.0`；`DATABASE_URL`、`APP_URL`、`WHATSAPP_*` 在应用目录之外的 `.env.production`，由 node 的 `--env-file` 读（进程环境变量优先于文件，所以文件里写 `PORT` / `HOSTNAME` 不生效）。`install-services.ps1` 拒绝应用目录里的路径，并用 `icacls` 把文件收紧到 SYSTEM + Administrators（用 SID，不受系统语言影响）。
- `HOSTNAME=0.0.0.0` 而不是 127.0.0.1：绑 127.0.0.1 时经反向代理换 Host 访问会重定向循环。代价是 3000 端口对所有网卡监听，靠 Windows 防火墙（默认拒绝入站，可再加显式 Block 规则）保证不对外，README 有检查命令。
- 调 `nssm` 不直接用 `& nssm …`：PowerShell 5.1 和 7 往原生程序传带引号的参数行为不一样，脚本自己按 CRT 规则拼命令行再用 `Process` 启动，两个版本结果一致（也避开 nssm 重定向时输出 UTF-16 的问题）。
- `update.ps1` 的顺序：**停服务 → 安装依赖 → 备份 → 迁移 → 构建 → 拷 `public\`、`.next\static\` → 删 `.next\standalone\.env*` → 起服务 → 健康检查**。备份排在安装依赖之后（备份脚本要用 `node_modules`）、迁移之前，且此时服务已停，备份是一致的；先停服务是因为 Windows 会锁住运行中的 node 打开的文件，构建会覆盖 `.next`。构建用占位 `DATABASE_URL`（和 Dockerfile 一样，构建期不连库），迁移和备份才读真实连接串（`node --env-file=… node_modules\drizzle-kit\bin.cjs migrate`，不是 `pnpm db:migrate`，因为后者的环境变量来自 `.env` 而不是生产环境变量文件）。健康检查要求 `/api/health` 200，并再取一个构建出来的 `_next/static/chunks/*.js` 要 200（证明静态文件真的拷对了）；删完 `.env*` 后再数一遍，仍有就中止。Windows 上 pnpm + standalone 的符号链接需要开发人员模式或管理员权限（`EPERM … symlink`），脚本在构建失败时提示。
- 回滚没有自动化：代码回退 = 切回旧提交重跑 `update.ps1`；迁移单向，迁移已改库且不兼容时靠 `update.ps1` 更新前的备份 `pg_restore --clean --if-exists`。
- Caddy：`Caddyfile.example`。Caddy 不配 `trusted_proxies` 时会丢掉客户端自带的 `X-Forwarded-For` 再写成真实连接地址，这时头里只有一段，`src/lib/client-ip.ts` 取最后一段就是它。IIS + ARR 只写了参考说明（ARR 默认是追加而不是覆盖，必须用 URL Rewrite 覆盖该头）。

**备份与恢复演练**（`scripts/backup.mts`、`scripts/restore-check.mts`；纯函数在 `src/lib/backup.ts`）
- `pg_dump -Fc --no-owner --no-acl`，参数数组（不拼 shell 字符串）；连接信息经 `PG*` 环境变量传，不进 argv（进程列表里看得见）也不打印。`PG_BIN_DIR`、`BACKUP_DIR`、`BACKUP_KEEP`（默认 14）在 `src/lib/env.ts` 里，脚本只经 `getEnv()` 读。
- 文件名 `<库名>_<UTC 时间>.dump`，字典序即时间序；先写 `.partial` 再改名；目标已存在就拒绝；保留策略只认本库命名模式的完整文件，别的文件（含别的库、手工放的东西）不碰；份数非法时抛错而不是删光。退出码 0 / 1 / 2（成功 / 失败 / 配置参数有误）。
- `restore-check`：在源库所在服务器上建 `restorecheck_<时间>` 临时库 → `pg_restore --exit-on-error` → 对 `public` 全部表和 `drizzle.__drizzle_migrations` 比 `count(*)` → `drop database … with (force)`（无论成败；删失败会明说并返回 1）。默认严格相等；`--lenient`（备份比源库旧的常见情形）只查缺表和迁移记录表行数，不比业务表行数：源库之后照常增删，两个方向都可能对不上。缺表始终算失败。要求账号有 `CREATEDB`；源库只读。
- **没有做**：自动异地复制（由老板选工具）、备份加密、`pg_dump` 失败的告警通知（只有退出码，Windows 看任务计划的 `LastTaskResult`）、WAL 归档 / 时间点恢复（RPO 就是备份间隔）、对备份内容做业务级校验（只比行数）。

**验证了什么（Mac）**：真实库副本（临时库，用完已删）上跑了备份、保留份数清理、拒绝覆盖、`PG_BIN_DIR` 找不到、连不上库、严格 / 宽松对比的各种差异（多表、多行、少行）、损坏的备份文件、临时库清理；Vitest 覆盖文件命名、保留策略、参数 / `PG*` 变量构造、行数差异判断、env 默认值。在 Mac 上用 `update.ps1` 同样的顺序做了等价演练：备份 → 迁移（带一个假 `.env` 在应用目录里，证明构建确实会把它拷进 standalone、删除步骤有效，且 `--env-file` 的值不会被 `drizzle.config.ts` 里的 `loadEnvFile` 覆盖）→ 占位库地址构建 → 拷静态文件 → `0.0.0.0:3400` 起 `server.js`：`/api/health` 200、换 `Host` 头无重定向、静态 JS 200（不拷则 404）；worker 以 `--import tsx` 启动，SIGINT 后「已退出」。Caddyfile 用 Caddy 官方镜像 `caddy validate` 通过，并确认伪造的 `X-Forwarded-For` 被改写。
**没有验证（需要在 Windows 机器上做）**：所有 `.ps1` 脚本本身（Mac 没有 `pwsh`，只做了人工审查和括号 / 引号配平检查）；NSSM 注册后的参数引号、自启动、崩溃重启、日志轮转、Ctrl+C 能否让 worker 优雅退出；`icacls` 权限；`Register-ScheduledTask`；Windows 防火墙规则（含「回环流量不受规则影响」这一假设）；符号链接权限；PostgreSQL 18 for Windows 的 `pg_dump.exe` 路径；IIS + ARR。`deploy/windows/README.md` 末尾有 10 项首次部署验收清单。**D26 的「实机验证」仍待老板的 Windows 机器。**

## 39. 个人数据：订座告知与会员匿名化（M6.3 已落地，D24）

新加坡 PDPA 要求收集个人数据时告知用途和保留期，并且在客人要求时能撤回。迁移 `0018_member_anonymise_audit_log`（会员表加 `anonymised_at`、改手机号 check、新建 `audit_log`）。代码在新模块 `src/modules/privacy/`（逻辑出口 `@/modules/privacy`，界面出口 `@/modules/privacy/components`），各模块自己的清理函数在 `members`、`reservation`、`notifications`。

**订座告知**：填资料那一步提交按钮上方一行小字（`Booking.privacy`，中英）：姓名和手机号只用于这次订座和有变动时联系，保留 24 个月。不带链接，不设必须勾选的框（D24）。

**保留期是手动的**：本期不做自动删除。保留满 24 个月后，由总部管理员在会员详情页点「匿名化」；客人要求删除个人数据时同样。README「个人数据」有做法。

### 匿名化做什么（唯一入口 `anonymiseMemberData(actorId, memberId)`，总部管理员）

一个事务里，依次走三个模块各自导出的函数（谁的表谁来改，`privacy` 只串起来，没有跨模块写表）：

| 位置 | 清掉（改成什么） | 保留 |
|---|---|---|
| `members` | 姓名 → `Anonymised`；手机号 → 墓碑号 `anon:<会员 id>`；`anonymised_at` = 现在 | 语种、首次 / 最近出现时间、id |
| `reservations`（该号码的全部预订，所有门店） | 客人姓名 → `Anonymised`；手机号 → 同一个墓碑号；备注 → 空 | 状态、人数、开始 / 结束时间、门店、桌台会话、公开编号、幂等键 |
| `notification_outbox`（收件人是该号码的行） | 收件人 → 墓碑号；`params.guestName` → `Anonymised`；已发出 / 已死的行 `last_error` 里出现的号码抹掉；**还没发出（pending）的行直接标成 dead**，`last_error` = `recipient anonymised before delivery`（收件人没了，不会再发）；渠道消息编号换成哈希（原编号里带号码，晚到的回执仍能对上，M29） | 状态（除 pending → dead）、尝试次数、时间、渠道回执状态、模板名、语种、其余参数 |
| `waitlist_entries`（候位） | 该号码还在等的行：姓名 → `Anonymised`，手机号、备注 → 空。已入座 / 已离开的行手机号早已清空、认不出是谁，称呼和备注留到营业日过后由清理任务去掉 | 状态、人数、时间、桌号 |
| `audit_log` | —— 新增一行：操作者、时间、`member.anonymise`、会员 id、`meta` 只有清了几条预订 / 通知 / 候位 | 不含姓名、号码、备注（测试检查） |

账单、点单、桌台会话不存个人信息，原样不动。所以经营看板（预订数、到店、no-show、实收）、账单、会员详情的历史统计在匿名化前后完全一致（测试对比）：预订上的手机号和会员的墓碑号是同一个，会员详情按它仍能查到这些预订。

**为什么用墓碑号而不是空值**：`members` 对 `(品牌, 手机号)` 唯一，手机号必须有值。`anon:<id>` 每个会员一个，不是合法的 E.164，所以不会被当成可发送的号码（入队通知的 zod 校验也拒绝）、也不会等于任何真实号码。**同一个真实号码以后再订座，`upsertMember` 在唯一索引里找不到它，会插入一个全新的会员**，不会复活或关联旧会员（测试覆盖）。`members_phone_e164` 这条 check 改成「没匿名化的必须是 E.164，匿名化的必须是 `anon:<数字>`」，两种形态不会混。

### 什么时候拒绝

- 操作者不是**启用中的总部管理员** → `forbidden`。server action 先 `requireRole("hq_admin")`（未登录跳登录、角色不够 403），服务层再按操作者 id 从数据库重读一次角色（`auth.getActiveStaffActor`），不信传来的旧对象；已停用的管理员、不存在的操作者都拒绝。
- 会员不存在 / id 不合法 → `not_found`。
- 这个号码还有**进行中的预订** → `live_bookings`（带条数），**一个字都不改**，界面提示「先取消或做完它们再试」。进行中 = 状态 `seated`（正在用餐），或状态 `confirmed` 且结束时间还没到（未来的和正在进行的）。已确认却早就过了结束时间、没人标未到店的预订不算进行中，照常清理（否则一条陈年旧单就能永远挡住匿名化）。
- 已经匿名化 → 成功，`already: true`，什么都不改，不重复写审计（幂等）。

### 并发

订座已经用「手机号事务级咨询锁」把同一个号码的订座排队（`lockPhone`，`reservation/phone-lock.ts`，`create.ts` 改用它）。匿名化在清理预订的第一步取**同一把锁**，再查进行中的预订、再清理：同一个号码的新订座插不进「检查」和「清理」之间。结果只有两种——订座先提交：匿名化看到它是进行中的预订，拒绝；匿名化先提交：订座之后用真实号码建一个全新的会员。两个匿名化同时来，后到的等锁，拿到锁后先重读会员，已匿名就直接返回 `already`（M25：原来还会清一遍通知和候位，中间用同一个号新登记的候位会被清掉），审计只有一行。锁的顺序统一是「先手机号锁、后会员行」，不会死锁。员工改订座时间也取这把锁（M24：原来不取，和匿名化同时发生时，刚改到将来的预订会被清掉姓名和号码）；匿名化过的预订（号码是墓碑号）改资料、改时间一律按 `bad_state` 拒绝（M24：原来只改备注会写回已清理的记录）。测试：模拟一个持锁的订座事务，匿名化会等它（去掉取锁那行，这个用例会失败，已验证）；真实 `createReservation` 与匿名化同时发起 6 轮，不变量成立；3 个匿名化同时发起。

### 审计日志 `audit_log`

`(id, brand_id, actor_staff_id, action, target_type, target_id, meta jsonb, created_at)`，`actor_staff_id` 外键 `ON DELETE SET NULL`（审计记录比账号活得久）。`meta` 只放数字和固定枚举。目前只有 `member.anonymise` 一种；以后别的敏感操作（停用员工等，M6.2 当时留下的缺口）可以复用。还没有查看审计日志的界面，需要时直接查表。

### 界面

- 会员详情（总部管理员）：右上「匿名化」按钮 → 右侧面板：说明用途、**会清除什么**（姓名和号码、备注、WhatsApp 通知里的姓名和号码，没发出的不再发）、**会保留什么**（次数 / 时间 / 状态 / 门店、账单金额）、「此操作无法撤销，客人以后再订座会是一位新会员」→ 「永久匿名化」/「取消」。提交中不能关面板；失败（有进行中预订、权限、其他）在面板顶部 `role=alert` 显示；成功后 toast，页面刷新。
- 已匿名的会员：标题「已匿名会员」、灰色「已匿名」徽章 + 说明（何时清除、历史和统计保留），不显示号码 / 语种，没有再次匿名的入口；预订历史和统计照常显示。
- 会员列表：同样的徽章，号码列显示 `—`（`maskPhone` 认得墓碑号，不会切出乱码）；**手机号搜索不会命中墓碑号**（墓碑里的数字也不行）；按姓名占位「Anonymised」仍能找到它们。
- 预订看板：墓碑号的预订不渲染 `tel:` 链接，显示 `—`（只有「已确认但早已结束」的陈年单会出现在看板上，其余状态已不可操作）。
- 只用 token 颜色；面板在 375 和 1024 宽度都看过。

### 测试

`privacy/anonymise.test.ts`（连库）：三张表清理（含「整个品牌里找不到旧号码和姓名」的全表扫描）、保留字段逐项对比、别人的数据不动、看板 / 订座统计 / 实收不变、审计行没有个人信息、幂等、进行中预订拒绝（含 seated、陈年旧单放行）、再订座得到全新会员、非管理员 / 停用管理员 / 不存在的操作者 / 非法 id、搜索与 `maskPhone`、数据库 check 拒绝错配、上述三个并发场景。`lib/anonymised.test.ts`（墓碑号）、`i18n/privacy-notice.test.ts`（告知行和面板文案在每个语种都有，告知行写明 24 个月且不带链接）。e2e 新增：总部管理员匿名化一个会员（取消不改、确认后页面和库都变了、号码搜不到），冒烟里断言订座页看得到告知行。

### 没覆盖 / 已知局限

- **没有自动删除**：保留期到了要人去点。没有「即将到期的会员」列表，也没有按保留期批量匿名化。
- **只按手机号找人**：同一个人换了号码，旧号码下的记录要分别匿名化；会员合并还没有（§29）。
- 匿名化不改**别的系统里的副本**：数据库备份文件里还有匿名化之前的数据，直到那份备份按 `BACKUP_KEEP` 轮换掉；WhatsApp / Meta 那边已发出的消息也不在我们手里。
- 没有查看审计日志的界面，也没有「导出这位客人的数据」（PDPA 的查阅请求）。
- 订座确认页 `/book/r/<编号>` 在匿名化后仍可打开（编号是不可猜的随机串），但页面上的姓名已是占位。
- 真实屏幕阅读器没测；暗色主题下面板只靠 token，没逐个目测。

## 40. 总部看板增强：趋势图按门店、CSV 导出（M6.6 已落地）

没有改表结构，没有新迁移，没有新增跨模块查询：「按门店」和导出用的都是 `getDashboard` 已经取回的各模块聚合（营业额 / 订座 / 开台按门店按日）。

### 趋势图「按门店」
- 数据：`buildDashboard` 的结果多了 `branchDaily`（每家门店一串每日点，和品牌合计 `daily` 一样零填充、同样升序）；`DailyPoint` 多了 `subtotalCents`、`paidBills`。每一天各店之和 = 品牌合计（测试验证）。
- 序列（`branch-series.ts`，纯函数）：门店 ≤ 8 家，每家一条线，没有任何活动的门店也保留（贴着 0 的线）。**> 8 家**时按范围内营业额（再到店人数、订座数，最后列表顺序）取前 7 家，其余并成一条「其他（N 家门店）」，中性灰。挑选标准与当前指标无关，所以切换指标不会换一批门店。
- 颜色**跟着门店走**（门店在列表里的顺序占 `--series-1…8`），不跟排名，隐藏别的线、切换指标都不会让谁换色。8 个分类色是 token（`globals.css`，浅 / 暗各一档，「其他」用 `--series-other` = `--chart-5`）；色值取自 dataviz 的验证调色板，用校验脚本对卡片面（浅 `#ffffff`、暗 `#131614`）验证：浅色相邻色盲 ΔE ≥ 11.8、正常视觉 ≥ 20.5；暗色 ≥ 10.1 / ≥ 21.1、对比度全部 ≥ 3:1。浅色下橙、青绿、黄、粉红四个色对比度不足 3:1（校验的 WARN）：靠图例文字、提示框逐条列名、表格视图补偿。组件里没有任何色值，只引用 CSS 变量。
- 界面：标题栏多一个「全部门店 / 按门店」开关（只有 ≥ 2 家门店才出现）。折线 2px、圆角连接、SVG 拉伸但线宽不变（`non-scaling-stroke`），悬停 / 聚焦出竖线和每条线上的圆点（只有一天时一直显示圆点）；**图例同时是显示 / 隐藏开关**（`aria-pressed`，隐藏后划线、色块变淡，至少保留一条）；提示框列出当天每条可见的线，数值在前、门店名在后，按数值降序，放在竖线一侧，不盖住圆点；表格视图在「按门店」下每家门店一列（隐藏的线也在表里）加一列合计，第一列固定。375 / 1440 都看过（见 TASKS）。
- 没做：线末端直接标门店名（线可能挤在一起，图例 + 提示框 + 表格负责识别）；纹理 / 虚线区分（强制颜色模式下线条仍是系统线色，识别靠图例和表格）。

### CSV 导出
- 入口：看板标题栏的「导出」菜单（下载图标 + 三项，说明文字、范围就是页面当前选的范围）。菜单项是普通链接 `/hq/export?kind=…&range=…`（自定义范围带 `from` / `to`），地址里没有个人信息。
- 路由：`app/[locale]/(staff)/hq/export/route.ts`，`GET`。路径在 proxy 的 `/hq` 拦截范围内（分店账号直接得到 403 页面）；handler 自己再查一次：未登录 401、非总部管理员 403（JSON，不含数据）；`getDashboard` 里还有第三道 `requireRole`。语种来自路由的 `[locale]` 段（和页面一样由 cookie / Accept-Language 定），表头按它取 `Dashboard.export.columns`。
- 范围：走和看板同一个 `resolveRange`（最长 92 天、拒绝颠倒 / 不存在的日期）。看板遇到坏范围会悄悄换成近 7 天，下载**不会**：文件内容和请求不一致会误导，所以坏范围、缺 `kind`、未知 `kind` 一律 **400**。
- 三份文件（`export.ts` 纯函数 `exportRows`，口径与看板一致）：
  | `kind` | 内容 |
  |---|---|
  | `daily` | 按门店按天明细：每家门店每天一行（零填充，先门店后日期）：营业额、小计、服务费和税、已付账单数、到店人数、开台数、订座数 |
  | `branches` | 分店汇总：对比表每家门店一行（含时区、状态、在用桌数、营业天数、到店 / 未到店 / 取消、未到店率 / 取消率、翻台率、人均消费） |
  | `ledger` | 已付账单按天汇总（品牌合计，每天一行）：已付账单数、小计、服务费和税（= 实收 − 小计）、实收 |
- 格式：UTF-8 **带 BOM**（Excel 才不会把中文读成乱码）、CRLF、RFC 4180 引号规则；金额是纯数字（12.34，单位写在表头里的 SGD，不带符号、千分位），比例是百分数（12.5 = 12.5%），分母为 0 的留空，不写 0；**公式注入防护**：字符串以 `= + - @`（或制表符 / 回车）开头就在前面补 `'`（门店名是管理员输入的，所以也要防）；数字单元格不经过防护，所以负数不会被加引号。响应头 `Cache-Control: no-store`、`Content-Disposition: attachment`（文件名只含 ASCII：`panda-tably-<kind>_<from>_<to>.csv`）、`X-Content-Type-Options: nosniff`。
- **没有个人信息**：只有门店名、日期和聚合数字，没有客人姓名 / 电话（连库测试在库里放了姓名和号码，三份文件都不含）。
- 通用的 CSV 拼装在 `lib/csv.ts`（`toCsv`、`guardFormula`、`money`），以后别的导出可复用。

### 测试
- 纯函数：`lib/csv.test.ts`（BOM / CRLF / 引号 / 公式防护 / 数字不加引号 / 金额转换）、`branch-series.test.ts`（≤ 8 家、恰好 8 家、> 8 家并入「其他」且合计不丢、并列和零活动的排序、缺数据的门店）、`export.test.ts`（三份文件的行、公式门店名、零活动、无个人信息、文件名）、`compose.test.ts`（每店每日点对齐、零填充、各店之和 = 品牌每日合计）。
- 连库：`hq/export/route.test.ts`（总部管理员 200 + 头 + BOM 字节 + 公式门店名 + 金额；`zh` 表头和中文门店名；三份都不含姓名 / 电话；分店经理 / 员工 403、未登录 401；坏参数 400、刚好 92 天 200）、`dashboard.test.ts` 加了按门店每日点（两个时区）。
- e2e：总部管理员打开菜单、三个链接地址正确、各下载 200 / `text/csv` / `attachment` / BOM、坏范围 400；分店经理访问导出地址 403。e2e 库只有一家门店，所以「按门店」只在手工走查里看（见 TASKS）。

### 已知限制
- `ledger` 是品牌合计，不分门店、不分费用名（按名字的费用分项只有范围合计，没有按天的聚合；要按天按门店的服务费和税看 `daily` 的「服务费和税」一列）。
- 导出的数字就是页面上的数字：翻台率用**现在**的桌数，营业额按付款时刻归日（见第 30 节）。
- 导出没有审计日志（谁在什么时候下载过）；没有限流（只有总部管理员能调，查询和看板同一条）。

## 41. 体验升级总纲（M7，2026-12-22 规划）

依据：2026-12-22 用演示环境逐页走查（食客端 Pixel 7，后台 1180×820，中文）。功能链路是通的，问题集中在「像不像一家餐厅的产品」和「忙的时候好不好用」。

### 走查发现

| 端 | 现状 | 为什么是问题 |
|---|---|---|
| 首页 | 是卖给餐饮老板的宣传页（「准备好升级你的餐厅体验了吗」「防撞单锁桌」），员工入口和订座并列；标题断行后读成「都从 / 从容」 | 来的人是食客，只想知道哪家店、几点开、能不能订 |
| 订座 | 三步，每步都要点「下一步」；人数有两套控件且快捷项没有 1 位；时段列表在卡片里再滚动，最后一行被切掉；「全部」筛选写成「时间」；日期框显示 12/22/2026 | 离「30 秒订完」差的是点击数和视线跳动，不是速度 |
| 订座 | 三处文案承诺「会用 WhatsApp 发确认」 | D27 已决定不接入，这是对客人的虚假承诺 |
| 确认页 | 只能看，不能自己取消、改时间，不能加日历 | 客人改主意只能打电话或直接不来，推高未到店率 |
| 点单 | 没有图的菜占一块很大的空图标；中文价格写成「起 $6.80」；看不到含税总额；不能写备注；要加水、买单只能招手 | 菜单是主角，现在主角是空方块 |
| 菜单后台 | 图片只能填网址，没有上传；没有辣度、素食、过敏原等标签 | 店里的人拿手机拍完照没地方传，所以菜单永远没图 |
| 桌态 | 7 张桌就占满一屏，空桌卡片大片留白；「换桌」「关台」竖排折行；「已用餐 6906 分钟」 | 忙时要一眼看全场；忘关的台没有被当成异常提示 |
| 出单 | 整单只能一次「已出」；侧栏占四分之一屏 | 菜是一道一道出的；后厨屏幕不需要导航 |
| 订座管理 | 只有当天列表 | 看不出哪张桌几点空，电话里答不上「七点还有位吗」 |

### 体验原则

1. **食客端先说人话**：每一屏只回答一个问题；不出现「锁桌」「同步」这类内部词。
2. **不承诺做不到的事**：通知通道没开，就不说会发通知（文案跟随能力开关）。
3. **后台先密度后装饰**：1024×768 一屏至少看到 15 张桌；异常（超时、忘关、催单）比正常更显眼。
4. **动作离对象最近、次数最少**：见下方指标。
5. **绿色只给主操作和选中态**：大面积绿底每屏最多一处；圆点纹理、渐变光晕、药丸形标签按需保留，不再逐块重复。圆角分三级（控件 / 卡片 / 弹层），不全部用最大圆角。衬线只用于店名和页面主标题。
6. **没有内容时改布局，不放占位**：没图的菜用纯文字行，不放灰块。

### 验收指标

| 流程 | 目标 | 怎么量 |
|---|---|---|
| 订座 | 从门店页到确认页 ≤ 4 次点击 + 姓名、手机号两个输入；脚本操作 ≤ 30 秒 | e2e 计点击数 |
| 加一道无选项的菜 | 1 次点击 | e2e |
| 散客开台 | ≤ 2 次点击（默认人数 = 桌子容量内的常用值） | e2e |
| 桌态密度 | 1024×768 不滚动可见 ≥ 15 张桌 | 截图脚本 |
| 触控 | 食客端和现场页 ≥ 44px | 扫描脚本 |
| 无障碍 | 关键页面 axe 无 serious / critical | axe 扫描（M7.8） |

### 菜品图片存哪

存进 Postgres 的 `media_assets`（bytea），经 `/media/<内容哈希>` 输出并永久缓存。理由：几百道菜、每张压到 200KB 以内，总量几十 MB；随 `pnpm backup` 一起备份，Docker / Windows / 本地都不用另配磁盘目录。上限：图片上千张或要做多尺寸时换对象存储，只改 `/media` 路由和上传服务。

## 42. 食客首页、两步订座与自助改约（M7.1 已落地，D28 / D29）

- **首页和 `/book`** 共用一套门店卡片：营业中 / 休息中、今天营业时间、2 位最早可订时间（单独 Suspense）。员工登录只在页脚。
- **「你的订座」**：这台设备订过座就显示。localStorage 只存公开编号（最多 5 个），展示时由服务端核对，结束或取消后自动移除。不提供按手机号查询（会泄露别人的预订）。
- **两步订座**（`booking-flow.tsx`、`slot-picker.tsx`）：① 人数、日期、时间同屏，点时间即进入 ② 姓名、手机号、选填备注。换人数或日期时保留还订得到的时间；时间被抢时退回 ①，给附近时间，填过的内容还在。第 ② 步占一条浏览器历史，手机返回键回到 ① 而不是离开页面。日期全部本地化，不用原生日期框。
- **自助取消 / 改时间**（`reservation/guest.ts`）：凭公开编号，仅 `confirmed` 且未到开始时间。取消与员工取消同一条路，「开始前」在行锁里判断。改时间按新订座规则（营业时间、提前量、可订范围、在线人数、每号每日上限），用餐时长沿用预订原来的（M28，和员工改时间一致，订座规则之后改了也一样），锁顺序为手机号咨询锁 → 预订行锁 → 门店行共享锁（复核营业时间），占桌由排他约束裁决，新时间没桌时原预订不变；最多 3 次（`reservations.guest_changes`，迁移 `0019`）。员工改时间不计次。门店停用后只能取消。
- **限流**：确认页、读时段的 server action、取消 / 改时间接口和订座回查接口共用一个按 IP 的桶，每分钟 60 次。
- **日历**：`/api/book/r/<code>/calendar?lang=`，只对 `confirmed` 提供，UTC 时间，文本按 RFC 5545 转义。
- **通知文案**：跟随 `canSendWhatsApp(类型)`（notifications 导出，读网页进程的环境变量，部署时要和 worker 用同一份）。没配置时食客端提示保存页面或加日历，员工改时间 / 取消时提示要自己打电话。
- **约定**：server action 里不能调用不带 locale 的 `getLocale()` / `getTranslations()`（`next/root-params` 不支持，会抛错），语种由客户端传入。

## 43. 菜品照片与标签（M7.2 已落地，D30）

- **数据**：`menu_items` 加 `spice_level`（0–3，空 = 未说明）、`tags`（signature / vegetarian / vegan / halal）、`allergens`（7 种）。新模块 `src/modules/media`，表 `media_assets(brand_id, hash, data bytea, byte_size, width, height)`，主键 `(brand_id, hash)`。迁移 `0021_dish_tags_and_media`。原有的 https 外链照常可用。
- **上传** `POST /api/media?x=&y=`：请求体就是文件，仅 hq_admin，和其他写接口一样核对 `Origin`（M20）。用 route handler 而不是 server action（后者请求体默认限 1 MB，也拿不到进度）。按文件头只收 JPEG / PNG / WebP，拒绝动图、超过 10 MB、超过 60 MP；按 EXIF 摆正、裁成 4:3（手机横拍的原生比例）、去掉元数据，输出不超过 200 KB 的 WebP，按内容哈希去重。解不开就拒绝，绝不原样保存。
- **读取** `GET /media/<hash>.webp`：不需要登录，永久缓存 + nosniff，未知地址 404。
- **清理**：换图或删图后没有菜品（含归档）引用就删除；传了没保存的图，超过 24 小时后在下一次上传时清掉。
- **「没勾」等于「未说明」**：任何界面都不能写成「不含」。
- **种子菜单**：24 道、5 个分类，双语，不带图。库里有示例之外的菜或分类时整个跳过。示例的标签和过敏原是示意值，**上线前必须由厨房逐道核对**。

## 44. 桌态看板与按菜出单（M7.3 已落地，D32）

- **桌卡**固定高度，每种状态一个主按钮，其余动作点卡片进面板。1024×768 带侧栏可完整看到 16 张桌。
- **异常规则和阈值**只在 `branch-tables/attention.ts` 的 `ATTENTION`：订座 15 分钟内到而桌还占着 > 疑似忘关台（超过预计结束 180 分钟；没有预计结束时间的开台满 360 分钟）> 超时 10 分钟 > 待清台 10 分钟。顶部提示条、桌卡边框、平面图共用这一份。
- **时长**统一用 `src/lib/duration.ts`；列表 / 平面图、厨房全屏等设备偏好用 `src/lib/device-pref.ts` 存 localStorage。
- **按菜出单**：状态记在 `order_lines.served_at`（迁移 `0020_order_line_served`，旧的已出批次整批回填）；批次为 served 当且仅当没有未出的行，在同一事务里重算。所有出菜和撤销先锁桌台会话行；操作是「设为」而不是「翻转」，重试不会反向。整单撤销只撤回让它出齐的那一次操作；关台后不能撤销。关台 / 结账提醒只列未出的菜。
- **演示现场**：`pnpm demo` 重建 `panda_tably_demo`（只认这个库名），造「周五晚高峰」；员工密码随机生成，只打印一次。`pnpm demo:start` 用它起开发服务器，需先停掉同目录已有的 `pnpm dev`。

## 45. 设置表单、开店清单与导航（M7.6 已落地）

- **设置表单**统一用 `FormSection` + `SaveBar`（`src/components/`）：有改动时保存区吸底，出错时焦点跳到第一个错误。未保存改动用 `useUnsavedWarning`；代码里跳转前先调 `confirmLeave()`。浏览器后退不拦截（Next 会保留页面状态）。任意日期输入用 `components/date-field.tsx`，不用原生日期框。
- **开店清单** 7 步：营业时间、桌台、在售菜品、订座规则、税费、员工账号、二维码。能从数据推出的都现查；`branch_setup` 只记「规则 / 税费已确认、二维码已打印、提醒已收起」（迁移 `0024_branch_setup`，升级前已在营业的门店全部视为已确认）。跨模块的组装在 app 层 `(staff)/_setup/`。
- **没开好的门店**：没有营业时间或没有桌台时，食客端显示「暂未开放在线订座」和电话。
- **复制门店**：新建时可从现有门店复制营业时间、订座规则、税费，仅 hq_admin。
- **导航**数据只在 `staff-shell/nav.ts`，侧栏、手机标签栏、⌘K 共用；新页面在那里加一项和中英文搜索词。

## 46. 订座时间轴与候位（M7.5 已落地，D33）

- **员工订座页按营业日取数**（`reservation/business-day.ts`：跨午夜营业归开始那天）。改时间 / 新建的时间格仍按自然日，总部看板从 M8.3 起也按营业日（§55）。
- **三个视图**：列表（已过时间 / 一小时内 / 稍后 / 已结束）、时间轴、候位；选择按设备记住。「还有位吗」复用员工口径的空位计算。
- **时间轴**排布是纯函数（`timeline-layout.ts`）。点空档新建时带 `tableId`，只有员工代订认它，该桌订不到按 `slot_taken` 返回。不做拖拽。
- **候位**表 `waitlist_entries`（迁移 `0022_waitlist`）。入座在一个事务里：锁候位行 → `openTable` → 改状态；同一组由行锁保证、同一张桌由开台唯一约束和占用排他约束保证。中途被订走返回 `table_booked`，不悄悄缩短时长。
- **预计等待**：坐得下的桌按预计结束时间排队，向上取整到 5 分钟；估不出就直说。可用时间满 30 分钟的空桌才提示。
- **隐私**：手机号只在等位时保留；营业日过后称呼、备注匿名化（读候位时做，worker 另外每小时做一次，见 §48）；会员匿名化覆盖还在等的候位记录（已结束的行见 §39）。不发通知。

## 47. 扫码点单与桌边请求（M7.4 已落地，D31）

- **菜单**：有图用图卡，无图用文字卡，不放占位；无选项的菜 1 次点击加入，原地加减；有选项或要写备注的进 `DishSheet`。备注 ≤ 100 字，同一道菜备注不同就是不同的行。
- **筛选**：没标注不等于不含。没标过敏原或辣度的菜留在结果里并写「请问服务员」。
- **账单**：下单前是预估，下单后是「到目前为止的账单」，都用 billing 的计算（`/api/t/<token>/quote`）；结束页的实收走 `/api/t/<token>/receipt`，要同时拿得出桌码和那一拨客人的会话凭据，只给金额。两个接口放在 app 层，因为 qr-ordering 不能反向依赖 billing。
- **换客保护**：`table_sessions.guest_key`，页面的动作和轮询都带它，上一拨客人留着的页面对不上就按已结束处理。
- **桌边请求**：`service_requests`（迁移 `0023`），加水 / 帮忙 / 买单。部分唯一索引 `(session_id, kind) WHERE resolved_at IS NULL` 保证同桌同类只有一条未处理；结束方式 done / cancelled / closed，关台时自动结束。限流每桌每分钟 10 次、每 IP 60 次。叫和撤带先后顺序（M13.2）：手机按桌码在 `sessionStorage` 存 `{clientId, seq}`（用不了退回内存），点的那一刻取号、重试沿用；服务端在会话行锁里只认比 `service_request_marks`（按会话、种类、clientId）记下的更大的序号，晚到的旧请求什么都不改，照常返回当前状态，不同手机互不影响。看板提示条、桌卡、平面图都会显示，新请求响一次（`src/lib/alert-sound.ts`，和厨房共用开关）。
- **看板配色**：绿色按钮只给当下该做的事。用餐中的「结账」是描边，客人要买单时才变绿。
- **厨房连点**：`isRepeatTap` 只忽略 400 毫秒内、24px 内的第二下指针点击；键盘操作总是算数。整块看板共用一份「上一次点击」：单道菜、整单已出、撤销、知道了跨票有效（按钮点掉后下一张票会顶到手指底下）。

## 48. 本机运行与验收（M7.8 已落地）

- **`pnpm local`**（`scripts/local.mts`）：在 `.local/` 里做生产构建，迁移数据库，起网站和 worker，默认端口 3310，和开发、e2e 的 `.next` 互不干扰。worker 用同一时刻的源码快照；崩了自动重启。构建后删掉产物里的 `.env*`，密钥只经进程环境传。`--demo` 用演示库，且不带 WhatsApp 发送凭据。
- 只监听本机时 `HOSTNAME=localhost`（用 127.0.0.1 时语种改写会无限重定向）。`--lan` 监听局域网并设 `ALLOW_LAN_HTTP=1`：生产模式下只额外放行私网 IPv4 的 http `APP_URL`。会话 cookie 仍带 `Secure`，所以员工只能在本机经 localhost 登录；分享、复制链接、屏幕常亮在 http 下不可用。
- 不装开机启动项或系统服务。
- **候位清理**：worker 启动时和每小时调 `purgeWaitlists`，清掉所有门店（含停用）过了营业日的候位个人数据；单店失败不影响其他店。
- **e2e**：`acceptance`（点击次数、1024×768 密度）、`a11y`（axe、44px 点按目标、横向溢出、纯键盘）、`concurrency`（两个浏览器同时操作）、`network`（断网、回信丢失、骨架屏）。忙时门店用 `seedDemo` 造在 e2e 库里。
- **限制**：没在真机、Safari、Windows 上验证；axe 暗色主题只在英文界面查。

## 49. 视觉统一（M7.7 已落地）

- **桌态提醒分两档**（`branch-tables/attention.ts` 的 `isUrgent`，补充 §44）：求助、结账、订座临近而桌仍占用、疑似忘关台用红色和三角图标；要水、超时、待清台过久用平静样式和各自图标，不只靠颜色区分。提示条先列急事，其余收成「另 N 项」。卡片和平面图用同一套规则。
- **标题不重复**：窄屏（没有侧栏）顶栏已经写着页面名，页内标题和它相同的页面给 `PageHeader` 加 `titleInBar`，标题只留给读屏。
- **现场页**（桌态、订座、出单）页头只有一行：标题、视图切换、主操作，不放说明文字。手机上查位和搜索折叠成按钮。
- **动效**时长统一用 `--default-transition-duration`（150ms）；系统开启「减少动态效果」时关闭过渡和动画。
- 药丸形只用于状态和筛选；衬线只用于客人端店名和页面主标题。
- 界面中文统一用「营业时间」「门店」「订座设置」。
- 共享 `Sheet` 的关闭按钮 44px，不要在调用处覆盖。点按目标 ≥ 44px 的范围见「点击区域」一条，由 `e2e/a11y.spec.ts` 把关；文字对比度由 `tokens.test.ts` 把关。
- 可访问名称必须包含可见文字；相邻的行内元素之间留一个空格，否则读屏拼出来的文字对不上。
- **实测**（1024×768）：时间轴 6 → 9 行，提示条显示时桌卡 16 张，订座列表 3 条；375×812 首个预订完整可见。
- **已知未改**：账单为 $0 时仍列出付款方式（要先定规则）。

## 50. M8 计划：营业补缺与可靠性（2026-12-23）

M7 之后自查的结论：界面和主流程齐了，但真开门营业会马上碰到下面几件事。都不需要外部账号、真机或老板提供资料，可以直接做。

**四个视角的问题**

1. **服务员：客人点错了，或厨房说没货，已经下的单怎么办？** 现在下了单就删不掉，账单只能照收。→ 退菜（M8.2，D34）。
2. **服务员：老人家不会扫码怎么办？** 现在员工没有入口替客人下单。→ 员工代点（M8.2，D35）。
3. **老板：打烊时抽屉里的现金对不对得上？** 现在只有营业额，没有按付款方式的合计。→ 日结（M8.3）。
4. **服务员：把刷卡点成了现金怎么办？** 已付账单冻结，改不了，日结就会对不上。→ 付款方式更正（M8.3，D37）。
5. **老板：哪几道菜卖得好？** 看板没有菜品维度。→ 菜品销量（M8.3）。
6. **恶意并发：十几个请求同时结账会怎样？** 结账事务里又另取一个数据库连接，连接池（10 个）会被占满、互相等待，整站卡住。→ M8.1。
7. **食客：用 iPhone 打开正常吗？** 自动测试只跑 Chromium。→ 加 WebKit（Safari 内核）和手机模拟（M8.4）。它不能代替真机，但能先挡掉大部分问题。
8. **恶意用户：拿 A 店账号调 B 店的接口呢？** 每个接口都各自做了校验，但没有一份「全部接口 × 全部角色」的测试兜底。→ M8.5。
9. **老板：上线那天部署脚本第一次跑就出错？** Docker 生产镜像和「备份 → 恢复」没有完整演练过。→ M8.6。
10. **一年后数据多了会变慢吗？** 没有用一年的数据量测过。→ M8.7。

**原则**：钱和订单的历史只追加、不抹掉（退菜、更正都留下谁、何时、为什么）；老规则不变时行为不变；每个子任务单独提交，GitHub 自动测试保持绿色。

## 51. 并发可靠性（M8.1 已落地）

- **事务里只用 `tx`**：调用别的模块的 service 也要把 `tx` 传进去，并且逐条 `await`，不要 `Promise.all`。事务已占一个连接，再向连接池要一个，并发数一到上限就会互相等死（原来的结账、客人下单、开台、换桌、改订座、员工账号都有这个问题）。Vitest 里的检测器（`src/lib/db/test-tx-guard.ts`，常开，生产代码不引用）会让违规的测试直接失败。
- **连接池**（`src/lib/db/index.ts`）：每个进程最多 10 个连接（`DATABASE_POOL_MAX`）。超时：取连接 5 秒、等锁 8 秒、单条语句 15 秒、事务空闲 30 秒、客户端兜底 20 秒。迁移和备份用自己的连接，不受影响。这些限制作为连接启动参数传给数据库，以后若在前面加 PgBouncer 要另配。
- **数据库忙或断开时**：页面显示出错提示和「重试」，不再一直转圈；已打开的客人页和看板显示「重新连接中」，恢复后自动接上。`proxy.ts` 查不了会话时放行到页面，由页面、action、接口自己查权限；查不了就报错，不会露出数据。
- **不收款关台** `closeWithoutPayment`（billing）：同一事务里锁会话行、查未付的单、关台，和客人下单串行，关台瞬间下的单不会漏收。经理强制关台跳过检查。
- **新建门店**（含复制设置、默认税费）是一个事务（M9.4）：中途失败什么都不留下，同一个网址名可以直接重试。来源门店的设置在事务外先读（`readBranchSettings`），写入函数都接受 `tx`。
- **整批替换的设置**（营业时间、特殊日期）先锁门店行：两个人同时保存，结果是其中一份，不会混成两份。
- **候位清理**只查还有过期个人信息的门店，不再逐店查询。
- **幂等键跟着内容走**：内容没变的重试沿用旧键，内容改了换新键（订座、购物车本来如此；付款方式更正和退菜表单 M11 起也是）。否则服务端按旧键回成功，界面报的是没发生的事。
- **返回键**：盖在页面上的一层（点单页各弹层、订座第 2 步、桌态页侧边面板）统一用 `useBackClose(open, close)`（`src/components/use-back-close.ts`）：打开时占一条历史记录，用别的办法关掉时把它退掉。同一页只用一个实例，几个弹层合成一个 `open`；新增弹层要接入。付款途中关掉面板，结果仍用提示告诉员工。
- **先扫码、后开台**：客人页在「还不能点菜」时每 5 秒自己看一次，员工开台后菜单自动出现。

## 52. 生产部署与备份（M8.6 已落地）

2026-12-23 在本机用 Docker 把 `compose.prod.yaml` 从首次部署、升级、故障恢复到「换一台新服务器」完整演练过；步骤以 README「部署」为准。真的 Linux 服务器、真域名 HTTPS 和 Windows 脚本还没有实机跑过。

- **项目名 `panda-tably-prod`**，不能和开发库的 `panda-tably` 相同：同名时在开发机上启动会接管开发库的容器和数据卷。
- **服务**：db / migrate / app / worker / backup。`backup`（`docker/backup.sh`）每天备份、保留 14 份、停机错过会补；恢复总是进一个新库并列出行数，确认后再改名换上，不覆盖正式库。备份还要自己复制到别的机器。
- **升级顺序**：备份 → `build` → `run --rm migrate` → `up -d --wait`。迁移失败时网站还在跑旧版本；直接 `up -d --build` 则会停站。
- **健康检查**：worker 每处理完一批写一次心跳文件，超过 11 分钟没写就标成 unhealthy；backup 超过 25 小时没有新备份也会。日志每个服务最多 5 × 10 MB。
- **环境变量有误**：网站进程打印变量名后直接退出，不会带病监听。
- **GitHub 的 `docker` 任务**：每次推送都构建镜像、起整套、检查健康、首页、登录页和 worker，再做一次备份和恢复。

## 53. 权限矩阵与防御约定（M8.5 已落地）

全部页面、接口、server action × 7 种调用者（未登录、停用账号、各角色、别家门店……）逐个测过，**没有发现越权**。查到并修掉的主要问题：总部看板 / 导出的超长日期范围会把进程内存撑爆（一个链接就能让整站停摆）；登录失败上限能靠并发绕过；查询失败时日志里带着桌码、手机号等参数；伪造 `X-Forwarded-For` 第一段可绕过按 IP 的限流；乱写的 id、文字、日期会变成 500。

以后写代码要守的约定：

1. **新页面、接口、action 必须登记**进 `src/app/access-matrix.test.ts` 的 `ENTRIES`（级别、合法参数、收对象 id 的写 `foreign`）。测试从文件系统找入口，没登记就失败。
2. **外部输入**：id 用 `dbId`，文字用 `textInput()`，日期用 `dateInput`（`src/lib/input.ts`）；门店 id 由 `requireBranchAccess` 校验。先查范围大小，再展开成列表。
3. **日志**：数据库错误在 `src/lib/db/scrub.ts` 统一抹掉参数和取值，保留 SQL、错误码、约束名和调用栈。不要把个人数据拼进自定义的错误信息。
4. **客户端 IP** 取 `X-Forwarded-For` 的最后一段（离应用最近的代理写的），前提是前面只有一层可信代理；套两层时要让内层把真实 IP 覆盖进这个头。没有代理、直接暴露时按 IP 的限流可以绕过，按桌码、手机号、邮箱的限流仍有效。
5. **排序号**的写入先拿 `lockSortOrder`（`src/lib/db/sort-lock.ts`），否则并发新建会撞号、同时拖拽会死锁。

已知取舍：知道员工邮箱的人在同一来源错 5 次只锁住这个来源，从多个来源累计错 30 次才把整个账号锁 15 分钟（D43）；限流计数在单个进程的内存里，重启清零。

## 54. 退菜、员工代点、$0 账单（M8.2 已落地，D34–D36）

- **退菜只追加**：`order_line_cancellations`（迁移 `0025`）记份数、原因、谁、何时、当时出了没有；订单行和批次小计保持下单时的样子，读订单行的地方都按「剩余 = 下单 − 退掉」算。新写读订单行的代码要用 `withCancellations` / `stillOrdered`（`qr-ordering/lines.ts`），不要直接用 `quantity`。
- **谁能退**：只有用餐中（没结账、没关台）的桌；没出的菜本店员工都能退，出了的要经理及以上。并发靠会话行锁、`expectedRemaining`（画面过期就不退）和 `requestKey`（重试只退一次；表单里改了份数、原因或备注就换新键；同一个键但份数或原因变了，服务端返回 `changed` 让画面刷新），数据库触发器兜底：累计退的不能超过点的。已有的未付账单在同一事务里重算。
- **厨房**：没出的菜被退时，票上显示红条并响提示音，点「知道了」才消失；关台后提示仍保留 30 分钟。退菜原因不给客人看。
- **员工代点**：和客人提交共用定价与写批次的代码，记 `order_batches.placed_by`，不动客人的共享购物车；有一道点不了就整单不下，选好的保留。提交走 `POST /api/branch/<id>/orders`（M12；未登录 401、不是本店员工 403，下单人取登录会话）。草稿（菜、幂等键、是否锁住）按会话存在 `sessionStorage`，整页刷新后还在；下成了，或这一拨客人已经走了才清掉。发送后没拿到明确结果时这份草稿锁住，只能原样重发（改了就换幂等键，前面那单会下两遍）；成功或服务端拒绝后解锁。登录过期按轮询那套提示重新登录，草稿保留。
- **应收 $0**：`markBillPaid` 返回 `nothing_due`，不记付款方式、不进营业额，走不收款关台，任何本店员工可用。

## 55. 日结、付款方式更正、菜品销量（M8.3 已落地，D37、D38）

- **营业日只有一个定义**（D38）：`businessDays`（`branches/hours.ts`）。营业日到「最后一次打烊后 3 小时」（`CLOSING_GRACE_HOURS`）为止，不早于次日 0 点，不晚于次日第一次开门；次日休息时最晚到再下一个 0 点。订座列表、时间轴、候位、日结、看板、付款更正都用它，新代码不要自己切天。营业日按**当前**营业时间现算：以后改营业时间，过去零点之后的记录可能换到另一天（总额不变），页面上有说明。
- **日结页** `/branch/<id>/closing`（经理及以上）：`closing/load.ts` 在 app 层拼 billing、qr-ordering、branches、auth 的导出，不跨模块读表。营业额 = 已付账单按付款时刻归日，和看板同一天的数字相同。现金清点只在屏幕和打印件上，不保存。打印永远白纸黑字（暗色只用于屏幕，见 `globals.css`）。
- **付款方式更正**（D37）：`correctPaymentMethod` 锁账单行，改 `bills.payment_method` 并追加 `bill_method_changes`；`(bill_id, request_key)` 唯一，重试只记一步，改选别的方式换新键。画面上看到的方式和库里对不上就不改；同一个 `request_key` 换了原方式或新方式不算重试，回「已被改过」（M20）。
- **不收款关台（还欠着钱的）**：经理强制关掉欠着钱的桌，同一事务写 `unpaid_closures`（谁、何时、菜品金额、含费用合计）。之后又收了款的不算核销。迁移 `0026` 给旧数据补行并标 `backfilled`，日结上写明当时没记录操作人。
- **菜品销量**：按 `item_id` 合并（选项、改名、归档都算同一道），名字取最近一次下单时的，只算已付账单，扣掉退菜。看板没有门店筛选，销量只跟日期范围走。

**同一时刻的数**（M22）：已付账单、未收款关台、退菜、已关会话、未结桌和付款更正在一个只读的 `repeatable read` 事务里读（页面和 CSV 共用 `closing/load.ts`），读到一半有人收款、退菜或改付款方式，不会漏算或算两次。总部看板的营业额和费用分项同样处理（M23，`hq/_dashboard/dashboard.ts`）；看板上的菜品销量、订座等仍各自查询。

## 56. 一年数据量下的性能（M8.7 已落地）

用 `pnpm perf:data` 造的数据（5 店一年，约 100 万订单行、680 MB），生产构建实测。毫秒，中位数 / p95；本机，只用来比前后。

| 页面或接口 | 前 | 后 | 数据库读取（缓冲区）前 → 后 |
|---|---|---|---|
| 厨房轮询（每 4 秒） | 128 / 131 | 5.3 / 7.9 | 361,397 → 616 |
| 厨房页 | 197 / 222 | 18 / 21 | 722,760 → 1,244 |
| 总部看板 7 天 | 112 / 161 | 38 / 47 | 227,243 → 38,794 |
| 总部看板 92 天 | 751 / 960 | 439 / 472 | 1,212,533 → 176,154 |
| 订座页（员工） | 31 / 38 | 29 / 36 | 6,854 → 872 |
| 日结页（今天） | 30 / 38 | 31 / 33 | 5,367 → 786 |
| 客人轮询 | 4.5 / 5.4 | 4.5 / 5.8 | 36 → 29 |

**容量**：一个应用进程、连接池 10，本机约 400 请求/秒开始明显变慢（改之前约 250）；60 部手机 + 5 块桌态板 + 3 块厨房屏约 21 请求/秒。瓶颈是 Node 主线程，不是数据库。每档只压了约 30 秒，没在生产硬件和真实网络上测过。

以后写代码要守的约定：

1. 按时间窗聚合的查询，`JOIN windowsTable(...)` 之外还要在 `WHERE` 里加 `withinWindows(...)`，否则会扫整张历史表。
2. 厨房待出单先用 `mayBeOpenTicket` 收窄到现场；改「待出」的条件时两处一起看。
3. `waitlist_due_idx` 的条件要和 `waitlist.ts` 的 `stillWaiting` / `scrubbable` 一致，不一致时索引用不上（结果仍对，只是慢）。
4. 客户端组件要用的常量放 `*-types.ts`；从 `schema.ts` 导入值会把 drizzle 打进浏览器包。
5. 迁移 `0027` 建索引时挡写不挡读，680 MB 的库约 0.2 秒。

已知但没动：员工页服务端渲染两遍、日结「还没结账的桌」一桌查一次、全部界面文案（压缩后 22 KB）内联进每个页面、菜品图没有缩略图。

## 57. 审查修复（M9 已落地，D40–D42）

2026-12-24 全项目审查里 P1、P2 共 14 项的修复。以后写代码要守的约定：

1. **员工页面的轮询只用 `usePoll`**（`src/lib/use-poll.ts`）：默认每 4 秒一次（订座管理页 20 秒）、请求 8 秒超时、上一次没回来就跳过、标签页在后台暂停。操作放进 `gate.act(...)`：期间轮询暂停，回来时丢弃操作前发出的结果；操作自己卡住 8 秒则提示断线并放开轮询（厨房照样收得到新单），操作真正回来时照旧作废更早发出的结果，并马上再对一次账。返回的 `problem` 分两种：`offline`（连不上、超时、5xx）和 `expired`（401 / 403，显示 `SessionExpired` 和重新登录入口，登录后回到原页面，带着查询参数——订座页的 `?date=`；提示条固定在顶部，出现时按本机提示音开关响一声，M17）。客人页另有 `GuestStore`，只共用间隔和超时常量。
2. **轮询走 `GET` 接口，不走 server action，读的时候不锁会话行**。「已点的菜」面板改用 `GET /api/branch/<id>/orders?session=<会话>`；别店的会话返回空列表。
3. **登录续期**：`/api` 不经过 proxy，所以 `getCurrentStaff` 续了数据库会话就同时写 cookie。服务端组件渲染时不能写 cookie，会抛错并被接住，那种请求 proxy 已经写过。
4. **改营业时间前先看预订**（D40）：`saveUnlessBookingsLost`（`reservation/hours-impact.ts`）在一个事务里先锁门店行，算出「按现在的时间放得下、按新的放不下」的已确认预订（停业和改门店时区算全部还没开始的），有要问的就什么都不改、返回名单，否则当场保存。界面带着看过的预订 id 再提交一次（服务端校验并限长 10000）；名单里出现没看过的就再问。每周营业时间、特殊日期、停业、改时区四个 action 都走它，以后加新的「会让预订扑空」的设置也走它。订座、客人改约、员工改约在事务里拿同一行的共享锁复核营业时间（`branches` 的 `isStillOpen`）。加锁顺序全站固定：手机号咨询锁 → 预订行 → 门店行 → 桌台行；保存方拿到门店行后不再锁预订行或桌台行。已知限制：确认过的预订在两次提交之间被改到另一个同样放不下的时间，不会再问；改小桌台容量不走这里，直接拒绝保存（D45，见第 16 节）。
5. **换桌后的旧页面**（D41）：`getEndedVisit` 凭会话凭据加同一门店查，还在用餐就只返回新桌号（`movedTo`），绝不返回新桌的 token；已结账照旧显示实收。
6. **账单一变，「还有没出的菜」的确认就作废**：付款返回 `stale` 或重新读到账单都要清掉，下一次付款由服务端重新检查。
7. **往后找可订日期**（`getNextAvailableDates`）固定最多 6 条查询。公开接口不要按天、按人数循环查库：连接池只有 10 个。逐日计算和单日查询共用 `daySlots`，`next-dates.test.ts` 里留着逐日查的旧写法做对照。
8. **主题**：判断规则只有 `src/components/theme.ts` 一份，首屏内联脚本由它转成字符串。换语种时根布局整个重建，由 `ThemeKeeper` 补回暗色。
9. **菜品编辑器**也用 `SaveBar`：出错弹提示并跳到第一处，没保存就离开会先问。没有输入框的错误处加 `data-invalid` 和 `tabIndex={-1}`，`focusFirstInvalid` 才找得到。

已知但没动：过了 0 点，食客页选不到当晚剩下的时段（见第 23 节）。（原来记的「编辑菜品时点归档，没保存的内容可能丢」已证实并修掉，见 §14。）

## 58. 审查收尾（M10 已落地，D43、D44）

同一次审查里 P3 的修复。规则写在各自的章节里（登录限流和过期会话 §11、订座管理轮询 §26、会员姓名 §29、延长上限 §31、点击区域 §32、轮询约定 §57），这里只记没有别处可放的：

1. **弹层一律用 Base UI 的 `Dialog` / `Sheet`**：快捷跳转（⌘K）原来是自己写的，Tab 会跑到背后的页面。
2. **单选用原生 `input type="radio"`**：付款方式改成和日结更正、点单选项一样，方向键能切换。
3. **停业只停线上订座**：扫码点单和员工操作照常，停业提示的文案按这个写。
   已知限制：代码比这句话严。停业门店可以开台、入座、结账、取消，但候位登记、员工代客订座、员工改预订时间会被拒（候位和改时间提示「本店已停业」，代客订座提示这个时间订不了）。这是定下的规则（M17.1）：停业期间继续拒收。
4. **CSS 不再依赖 `shadcn` 包**：只用到三个状态变体（`data-open` / `data-closed` / `data-disabled`），直接写在 `globals.css`。以后用 shadcn CLI 加组件，若用到别的变体要自己补。
5. **长文件拆分**：`item-editor.tsx` 的选项组在 `option-groups.tsx`；`floor-sheet.tsx` 的开台表单在 `open-form.tsx`，入座 / 换桌 / 关台确认在 `sheet-confirms.tsx`。都是原样搬移。

没动：`drizzle-kit` 带入的旧 esbuild 有中等级别公告，只影响开发机，已是最新版，等上游更新。

## 59. 深度排查与加固（M11 已落地，D45、D46）

按业务域分头排查，问题先用测试复现再修。以后写代码要守的约定：

1. **编辑表单带着打开时的版本提交**：菜品带 `version`，员工带打开时的值；对不上就拒绝并保留已填内容，不静默覆盖。
2. **锁外读到的结论，拿到锁后再核一次**：营业时间用 `isStillOpen`（§57 第 4 条的加锁顺序），桌台容量用 `createBlock` 的 `minCapacity` / `lockTable`（§16）。
3. **员工面板绑定打开时的会话**：结账、关台、换桌、代点一律带那个 `sessionId`；这桌换了一拨客人，面板自己关掉。
4. **幂等键跟着内容走**：原样重试沿用，改了内容换新键；服务端对同一个键带不同内容的处理不一样：订座返回 `idempotency_conflict`；下单和代点直接返回原来那一批，所以结果不明的代点草稿锁住，只能原样重发。
5. **某家门店页面里的钟点按门店时区**：包一层 `<BranchTimeZone>`，不在每个调用处传时区。跨门店的数据（员工末次登录、会员到店日期、总部日期范围）用默认时区。
6. **server action 在浏览器端排队、一次只发一个，本身没有超时**：加超时只能让界面报错，重试仍排在卡住的请求后面。所以会被人反复点、丢不起的写请求不用 server action（第 7 条）。桌态看板和结账面板只剩退菜、代点菜单两个还是 server action。
7. **客人端、员工代点和看板操作的写请求走可中断的接口（M12、M13）**（`/api/book/…`、`POST /api/t/<token>/<op>`、`POST /api/branch/<id>/orders`、`POST /api/branch/<id>/floor/<op>`，op = open / seat / move / close / extend / clear / resolve / bill / pay）：浏览器用 `postJson`（`src/lib/post-json.ts`，超时中断请求），route handler 用 `jsonPost`（`src/lib/json-route.ts`）补回 server action 自带的防护：只收 `application/json`（415）、跨站校验同 Next（403）、请求体 ≤ 1MB（413）、`no-store`。业务结果（含限流、校验失败）一律 200。超时只代表没等到回应，所以每个写接口重试都要能认出同一次操作（加菜 `clientKey`、增减 `changeKey`、下单和代点幂等键；删一行本来就幂等）。看板操作：开台带 `requestKey`（存 `table_sessions.request_key`，同键且还在用餐、桌号一致 = 成功，否则 `badState`；浏览器对同一张桌同样的人数时长沿用同一个键，拿到结果或看到桌上有人就丢掉）；换桌带 `fromTableId`（会话已不在那张桌就不动）；延长带 `expectedEndAt`（对不上就不再延长，按成功返回）；关台对已经不在用餐的会话直接算成功、不再记核销；收款对已付账单回 `alreadyPaid`；入座、清台、「已处理」本身幂等。浏览器 8 秒超时，超时和断网自动重发两次，401 / 403 不重发、提示重新登录。`/api` 不经过 proxy，员工接口自己查登录和门店。写接口的请求体在权限矩阵的恶意输入测试里逐项换坏值。

高峰与断线演练（本机，同机有其他任务，数字有噪声）：约 50 / 100 / 200 请求每秒三档无死锁、无 500；最高档下单 p95 0.21 秒、收款 0.29 秒。同一时段并发订座 20 / 50 / 100 / 200 笔，提交 p95 约 0.35 / 0.66 / 1.1 / 2.7 秒。停库、挂起库、重启和强杀应用与通知 worker 后，下单、加菜、收款金额与数据库一致，通知各发一次。

**已知限制（没改）**

- 订座：第一次请求超时后还卡在服务端没提交时，客人**改了内容**再提交，回查查不到，之后两条都可能订上（受每号每店每天 2 个的上限约束）。原样重试不受影响。数据库锁等待上限 8 秒、短于页面的 10 秒，正常情况下卡住的请求会先报错。
- 被浏览器中断的请求仍可能晚到服务端执行。带编号的认得出重复，叫服务员和撤回按序号忽略旧的（§47）。`sessionStorage` 用不了的手机刷新后换新身份，刷新前发出去的呼叫晚到仍可能生效（下一次轮询按服务端实际状态显示）。用浏览器「复制标签页」开出的两页共用一个身份，可能有一次点按被当成旧请求忽略，页面按实际状态显示，再点一次即可。
- 看板操作现在并行发出（原来 server action 是一个个发的）：两个操作的回应倒着回来时，桌态可能短暂显示旧的，下一次轮询（4 秒内）对齐。有操作在途的桌，它的按钮先禁用。
- 换桌成功但回应丢了、重发前同事又把这桌挪走或结了账：重发会提示「这桌在别处改过」，以刷新后的桌态为准。
- 经理「不收款关台」之后，别的平板上还开着的账单仍能点收款：收了之后日结按已付算，那笔未付记录不再列出。这是定下的规则（M17.4）：方便事后记账；桌子清台之后就收不了了。
- 看板换桌和散客开台超过桌台容量只提醒、不拦（M17.2，员工现场判断）；只有候位入座会拒绝坐不下的桌（开台后在桌台行锁下再核一次，M11.6）。
- 手机横屏下桌台面板可滚动区域很小；新建订座的日期格里「Tomorrow」超出 4px。

## 老板拍板记录（2026-12-16：「都按照你的建议来」）

前面各节「待拍板」的事项统一按下表定。「保持」= 代码已经是这样；「已完成」= M5.0 已落地（实现细节见第 31 节）。

| # | 事项 | 决定 | 状态 |
|---|---|---|---|
| D1 | 订座规则默认值（30 分钟一格、用餐 90 分钟、最少提前 60 分钟、最多提前 30 天、1–10 人） | 保持；**清台缓冲默认改为 10 分钟**（0 分钟会让下一拨客人坐上没收拾的桌） | 已完成（M5.0，§18、§31） |
| D2 | 最后入座 | 保持「打烊前吃完」，不设最后入座例外 | 保持 |
| D3 | 用餐时长按人数分档 | 暂不做，固定时长 | 保持 |
| D4 | 规则按门店各存；节假日「每年重复」、批量导入公共假期 | 保持按门店存；节假日逐天录入，暂不做重复和导入 | 保持 |
| D5 | 防刷数字（每号每店每天 2 单、全品牌未开始 6 单、每号 10 分钟 8 次、每 IP 10 分钟 30 次） | 保持 | 保持 |
| D6 | 手机号：8 位按 +65；不做 OTP | 保持 | 保持 |
| D7 | 大桌留给大团 | 暂不做，仍按「能坐下的最小桌」 | 保持 |
| D8 | 预订备注（儿童椅、过敏等） | **加**：选填，≤200 字；订座页可填，员工预订列表和看板桌卡可见 | 已完成（M5.0，§21、§23、§26、§31） |
| D9 | 客人超时不走 | **加「延长 30 分钟」按钮**（用餐中的桌，延长占用；撞上后面的预订就提示）＋看板「超时」徽章；不自动延长 | 已完成（M5.0，§22、§31） |
| D10 | 待清台的桌能被归档 | **不允许**：有活会话（用餐中 / 待清台）的桌归档时拒绝 | 已完成（M5.0，§16、§31） |
| D11 | 到店规则（最早提前 60 分钟入座、15 分钟起标迟到、迟到不顺延） | 保持 | 保持 |
| D12 | 员工代客订座（电话订座）；改人数、姓名、电话 | **加**：员工在预订管理页代客新建（不受提前量、最远天数、限流限制，仍走同一套占桌防撞单），并可改人数 / 姓名 / 电话 / 备注 | 已完成（M5.0，§21、§26、§31） |
| D13 | 自动 no-show、候位 | 自动 no-show 不做；候位已由 D33 改为做简版 | 部分取代 |
| D14 | 出单票龄阈值 10 / 20 分钟 | 保持，不按菜品区分 | 保持 |
| D15 | 厨房和吧台分档口 | 暂不分，一店一个出单列表 | 保持 |
| D16 | 关台时还有没出的菜 | **加二次确认**：列出未出的批次，确认后才关台 | 已完成（M5.0，§27、§28、§31） |
| D17 | 新单提示音 | **加**：新票到达时提示音，默认开，每台设备可关（存在本机） | 已完成（M5.0，§27、§31） |
| D18 | 同桌 +/- | 已改为累加（见第 24、25 节） | 已完成 |
| D19 | 订座成功页刷新即丢 | **加**不可猜的预订编号和可刷新的确认页 `/book/r/<code>`（以后 WhatsApp 消息也放这个链接） | 已完成（M5.0，§23、§31；消息里的链接要等设置 `APP_URL` 且 worker 接线） |
| D20 | 通知 worker 常驻方式、WhatsApp 回调签名 | M5.5 已选：常驻 `pnpm worker` 进程（自托管容器里一个独立服务）；回调同时支持 Meta `X-Hub-Signature-256` 验签和共享密钥（§33）。适配器当时发纯文本；M6.1（D23）已改发模板，真正送达还要 Meta 模板审核 | M5.5 |
| D21 | 食客菜品备注、呼叫服务员、在线支付 | 暂不做（服务端已支持 `note`，以后加输入框即可） | 保持；备注和呼叫服务员已由 D31 改为做，在线支付仍不做 |
| D22 | 员工账号管理界面（现在只能用 `pnpm staff:create`） | 总部管理员可建 / 停用任何角色、重置密码；分店经理只能管本店的 `branch_staff`。重置密码 = 管理员输入新密码（不发邮件、不显示旧密码），停用即踢掉所有会话。不做员工自助找回密码 | 已完成（M6.2，§37） |
| D23 | WhatsApp 通知上线方式 | 用 Meta 审核过的模板消息（category = utility），模板名和参数顺序放配置里；没配模板名就仍记日志，不发纯文本。被拒（131047 等）进 `dead` 并写原因 | 已完成（M6.1，§36） |
| D24 | 个人数据（新加坡 PDPA） | 订座表单加一行告知（用途：确认订座和通知；保留期 24 个月），不设必须勾选的框。会员页可「匿名化」：清掉姓名和手机号，保留统计；保留期到了由经理手动触发（不做自动删除） | 已完成（M6.3，§39；匿名化由总部管理员执行，不是经理） |
| D25 | 外带点单入口 | 本期不做（需要取餐时间和在线支付，等 D21 的支付通道定了再说）；账单已支持外带税率 | 暂缓 |
| D26 | Windows 服务器部署 | 提供 Windows 原生部署包（NSSM 注册服务、每日 `pg_dump` 任务、说明）；Docker 路线保持 Linux | 已完成（M6.4 / M6.5，§38；脚本已写好，Windows 实机验证待老板的 Windows 机器） |
| D27 | Meta / WhatsApp 接入 | 2026-12-21 老板决定先不做 Meta 入口，只保留接口：不申请账号和模板，不配 `WHATSAPP_*`；通知照常入发件箱，worker 用日志适配器处理（不会真发）。以后要接入：按 README「怎么申请 WhatsApp 模板」申请、填环境变量、重启 worker，代码不用改。订座不需要等模板 | 暂缓 |
| D28 | 食客自助取消 / 改时间 | 凭确认页链接（96 位随机编号）即可操作，不另设密码。开始时间前都能取消；改时间走和新订座相同的规则（提前量、可订范围），一条预订最多改 3 次。入座后不可操作 | M7.1 |
| D29 | 通知文案 | 没有配置 WhatsApp 发送能力时，界面不出现「会发 WhatsApp」；改为提示客人保存确认页或加日历 | M7.1 |
| D30 | 菜品图片存储 | 存 Postgres（§41），上传时压成 WebP、去掉 EXIF | M7.2 |
| D31 | 菜品备注、呼叫服务员、请求买单 | 改变 D21 的「暂不做」：三项都做。备注限 100 字；呼叫只有「加水 / 需要帮忙 / 买单」三种，同类未处理前不重复提交。在线支付仍不做 | M7.4 |
| D32 | 按菜出单 | 厨房可逐道标「已出」，也保留整单一键；整单状态由各道推导 | M7.3 |
| D33 | 现场候位 | 做简版：姓名、人数、手机号（选填）、预计等待，叫号靠人喊；不发通知 | M7.5 |
| D34 | 退菜 | 未付款前可退，必须选原因（客人改主意 / 点错 / 售罄 / 菜有问题 / 其他），记下谁、何时。还没出的菜本店员工都能退；已出的菜要经理。可以只退一部分数量。厨房和客人手机上显示「已取消」，账单不计；已付款的账单不能退 | M8.2（按建议先做，可改） |
| D35 | 员工代点 | 从桌态的桌台面板进入，和客人用同一份菜单、同一套价格和售罄规则，直接成一单送厨房，不动客人的购物车；记下是哪位员工点的 | M8.2（按建议先做，可改） |
| D36 | $0 账单 | 应收为 $0（没点菜，或全部退了）时不列付款方式，只给「不用收款，关台」；不产生已付账单，不计入营业额 | M8.2（按建议先做，可改） |
| D37 | 付款方式更正 | 只能改方式（现金 / 刷卡 / 其他），不能改金额；经理及以上，限付款当个营业日内；留下原方式、谁改的、何时。退款不做 | M8.3（按建议先做，可改） |
| D38 | 营业日几点结束 | 最后一次打烊后 3 小时内收的款仍算当晚，但不晚于下一次开门 | M8.3（按建议先做，可改：一个常量） |
| D39 | 客人看购物车时菜价变了 | 提交时先提醒并列出新旧价格，客人确认后才下单；涨价、降价都提醒 | 已完成（§24，2026-12-24 老板同意） |
| D40 | 改营业时间、设休息、停业时已有预订 | 先列出会受影响的预订，确认后才保存；不自动取消，由员工联系客人 | M9.2（按建议先做，可改） |
| D41 | 换桌后客人手机上的点单页 | 说明已换到哪一桌、请扫新桌的二维码；不把旧页面自动转到新桌 | M9.3（按建议先做，可改） |
| D42 | 通知的先后 | 同一个收件人按入队顺序发，前一条没有结果就先不发后一条 | M9.4（按建议先做，可改） |
| D43 | 登录失败几次锁定 | 同一邮箱在同一 IP 5 次、同一 IP 20 次、同一邮箱跨所有来源 30 次，锁 15 分钟；别人在别处输错不再轻易锁住员工 | M10.1（按建议先做，可改） |
| D44 | 线上订座填了已有会员的手机号，姓名不同 | 不改会员的姓名，预订上照填的显示；员工代订或改资料时才改 | M10.4（按建议先做，可改） |
| D45 | 改小桌台最多人数时，桌上还有坐不下的预订 | 和归档一样拒绝保存，提示个数和最早时间，先换桌 | M11（按建议先做，可改） |
| D46 | 上一拨客人的手机在换客后刷新或重开点单页 | 先出「上一餐已结束」的确认页，点了才进点单页；第一次扫码和同一拨客人不多一步 | M11（按建议先做，可改） |
