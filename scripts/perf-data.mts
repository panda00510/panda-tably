// 性能测试数据（M8.7）：5 家门店、每店 25 张桌、整整一年的经营数据 + 一个「现在正忙」的晚上。
// 用法：DATABASE_URL=postgres://…/panda_tably_perf pnpm perf:data
// 只认库名以 panda_tably 开头且带 perf 的库（会清空全部业务表再重灌，可重复执行）；NODE_ENV=production 直接拒绝。
// 全部用集合式 SQL，约一分钟。人名、手机号一眼就能看出是假的（+65 8…、Perf Guest）；员工账号没有可用密码。
// 门店时区按运行时刻选一个固定偏移时区，使「现在」总是当地 19 点多：任何时候跑，都有一个晚高峰现场。
// 随机数用固定种子，同一时刻跑两次数据一致。
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const url = process.env.DATABASE_URL ?? "";
const dbName = url ? new URL(url).pathname.slice(1) : "";
if (process.env.NODE_ENV === "production") throw new Error("perf-data 不能在 NODE_ENV=production 下运行");
if (!/^panda_tably(_[a-z0-9]+)*_perf(_[a-z0-9]+)*$/.test(dbName))
  throw new Error(`perf-data 会清空整个库，只认性能测试库（panda_tably…_perf…），当前是「${dbName || "未设置 DATABASE_URL"}」`);

// Etc/GMT 的符号是反的（Etc/GMT-8 = UTC+8）。
const ahead = ((19 - new Date().getUTCHours() + 36) % 24) - 12;
const TZ = `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;

const BRANCHES = 5;
const TABLES = 25; // 每店
const DAYS = 365;
const VISITS = 80; // 每店每天开台
const BOOKINGS = 50; // 每店每天订座（前 SEATED 条到店入座）
const SEATED = 37;
const WAITS = 20;
const MEMBERS = 25_000;

const statements: [string, string][] = [
  [
    "清空",
    `DO $$ DECLARE t text; BEGIN
       SELECT string_agg(format('%I', tablename), ', ') INTO t FROM pg_tables WHERE schemaname = 'public';
       EXECUTE 'TRUNCATE ' || t || ' RESTART IDENTITY CASCADE';
     END $$`,
  ],
  [
    "上下文",
    `CREATE TEMP TABLE ctx ON COMMIT DROP AS
       SELECT '${TZ}'::text AS tz, now() AS now, (now() AT TIME ZONE '${TZ}')::date AS today`,
  ],
  // 门店当地「today - d 天」的几点几分。
  [
    "时间函数",
    `CREATE FUNCTION pg_temp.local_at(d int, minutes double precision) RETURNS timestamptz LANGUAGE sql STABLE AS
       $$ SELECT ((today - d)::timestamp + minutes * interval '1 minute') AT TIME ZONE tz FROM ctx $$`,
  ],
  // ---------- 基础资料 ----------
  [
    "门店",
    `INSERT INTO brand_settings (brand_id) VALUES (1);
     INSERT INTO branches (id, slug, name, address, phone, timezone) OVERRIDING SYSTEM VALUE
       SELECT b, 'perf-' || b, jsonb_build_object('en', 'Perf Branch ' || b, 'zh', '性能测试' || b || '店'),
              jsonb_build_object('en', b || ' Test Street', 'zh', '测试路' || b || '号'), '+65 6000 000' || b, ctx.tz
       FROM generate_series(1, ${BRANCHES}) b, ctx;
     INSERT INTO branch_hours (branch_id, weekday, opens_at, closes_at)
       SELECT b, w, '11:00', '23:00' FROM generate_series(1, ${BRANCHES}) b, generate_series(1, 7) w;
     INSERT INTO reservation_rules (branch_id) SELECT generate_series(1, ${BRANCHES});
     INSERT INTO branch_setup (branch_id, rules_reviewed_at, tax_reviewed_at, qr_printed_at, dismissed_at)
       SELECT b, now(), now(), now(), now() FROM generate_series(1, ${BRANCHES}) b;
     INSERT INTO tax_rules (branch_id, order_type, seq, name, rate_bp, cascading)
       SELECT b, r.t, r.seq, r.name, r.bp, r.c FROM generate_series(1, ${BRANCHES}) b,
         (VALUES ('dine_in', 1, 'Service Charge', 1000, false), ('dine_in', 2, 'GST', 900, true), ('takeaway', 1, 'GST', 900, false)) r(t, seq, name, bp, c)`,
  ],
  [
    "员工",
    `INSERT INTO staff_users (id, email, name, password_hash, role, branch_id) OVERRIDING SYSTEM VALUE
       SELECT 1, 'perf.admin@perf.invalid', 'Perf Admin', 'no-login', 'hq_admin', NULL
       UNION ALL
       SELECT 1 + (b - 1) * 4 + n, 'perf.' || b || '.' || n || '@perf.invalid', 'Perf Staff ' || b || '-' || n, 'no-login',
              CASE WHEN n = 1 THEN 'branch_manager' ELSE 'branch_staff' END, b
       FROM generate_series(1, ${BRANCHES}) b, generate_series(1, 4) n`,
  ],
  [
    "菜单",
    `INSERT INTO menu_categories (id, name, sort_order) OVERRIDING SYSTEM VALUE
       SELECT c, jsonb_build_object('en', 'Perf Category ' || c, 'zh', '测试分类' || c), c FROM generate_series(1, 8) c;
     INSERT INTO menu_items (id, category_id, name, description, price_cents, option_groups, sort_order) OVERRIDING SYSTEM VALUE
       SELECT i, (i - 1) / 10 + 1,
              jsonb_build_object('en', 'Perf Dish ' || i, 'zh', '测试菜品' || i),
              jsonb_build_object('en', 'A generated dish used only for performance testing, number ' || i, 'zh', '只用于性能测试的示例菜品，第 ' || i || ' 道'),
              400 + (i * 137) % 2400,
              CASE WHEN i % 3 = 0 THEN jsonb_build_array(jsonb_build_object(
                     'id', 'size', 'name', jsonb_build_object('en', 'Size', 'zh', '份量'), 'minSelect', 1, 'maxSelect', 1,
                     'options', jsonb_build_array(
                       jsonb_build_object('id', 'reg', 'name', jsonb_build_object('en', 'Regular', 'zh', '普通'), 'priceDeltaCents', 0),
                       jsonb_build_object('id', 'large', 'name', jsonb_build_object('en', 'Large', 'zh', '大份'), 'priceDeltaCents', 200))))
                   ELSE '[]'::jsonb END,
              (i - 1) % 10
       FROM generate_series(1, 80) i;
     INSERT INTO branch_menu_items (branch_id, item_id, sold_out, price_override_cents)
       SELECT b, i, i % 29 = 0, CASE WHEN i % 11 = 0 THEN 990 END
       FROM generate_series(1, ${BRANCHES}) b, generate_series(1, 80) i WHERE i % 29 = 0 OR i % 11 = 0`,
  ],
  [
    "桌台",
    `INSERT INTO dining_areas (id, branch_id, name, sort_order) OVERRIDING SYSTEM VALUE
       SELECT (b - 1) * 3 + a, b, jsonb_build_object('en', (ARRAY['Main hall', 'Patio', 'Private rooms'])[a], 'zh', (ARRAY['大厅', '户外', '包间'])[a]), a
       FROM generate_series(1, ${BRANCHES}) b, generate_series(1, 3) a;
     INSERT INTO dining_tables (id, branch_id, area_id, code, capacity_max, qr_token, pos_x, pos_y) OVERRIDING SYSTEM VALUE
       SELECT (b - 1) * ${TABLES} + t, b, (b - 1) * 3 + a, (ARRAY['A', 'B', 'P'])[a] || (i + 1),
              (ARRAY[2, 4, 4, 6, 2, 4, 8, 4, 6, 10])[i + 1], 'perfqr' || lpad(((b - 1) * ${TABLES} + t)::text, 16, '0'),
              (i % 5) * 3, (i / 5) * 3
       FROM generate_series(1, ${BRANCHES}) b, generate_series(1, ${TABLES}) t,
            LATERAL (SELECT CASE WHEN t <= 10 THEN 1 WHEN t <= 19 THEN 2 ELSE 3 END AS a) x,
            LATERAL (SELECT t - CASE x.a WHEN 1 THEN 1 WHEN 2 THEN 11 ELSE 20 END AS i) y`,
  ],
  // ---------- 开台（历史 + 今天 + 现场） ----------
  [
    "开台（临时表）",
    // kind: past = 历史，lunch = 今天已结束，live = 用餐中，cleaning = 待清台。booking = 由订座入座。
    `CREATE TEMP TABLE visit ON COMMIT DROP AS
     WITH v AS (
       SELECT b, d, n, n % ${TABLES} + 1 AS t, 'past' AS kind,
              pg_temp.local_at(d, 660 + (n / ${TABLES}) * 150 + (n % ${TABLES}) * 4 + floor(random() * 10)) AS opened_at,
              n % 2 = 0 AND n / 2 < ${SEATED} AS booking
       FROM generate_series(1, ${BRANCHES}) b, generate_series(1, ${DAYS}) d, generate_series(0, ${VISITS - 1}) n
       UNION ALL
       SELECT b, 0, n, n % ${TABLES} + 1, 'lunch', pg_temp.local_at(0, 660 + (n / ${TABLES}) * 120 + (n % ${TABLES}) * 3), n < 20
       FROM generate_series(1, ${BRANCHES}) b, generate_series(0, 34) n
       UNION ALL
       SELECT b, 0, 100 + t, t, CASE WHEN t <= 18 THEN 'live' ELSE 'cleaning' END,
              ctx.now - CASE WHEN t <= 3 THEN 95 + t * 8 ELSE (t * 11) % 70 + 4 END * interval '1 minute', t BETWEEN 7 AND 14
       FROM generate_series(1, ${BRANCHES}) b, generate_series(1, 20) t, ctx
     )
     SELECT row_number() OVER (ORDER BY v.opened_at, b, n)::int AS id, v.b, v.d, v.n, (v.b - 1) * ${TABLES} + v.t AS table_id, v.kind, v.booking, v.opened_at,
            CASE v.kind WHEN 'live' THEN NULL WHEN 'cleaning' THEN ctx.now - interval '5 minutes' ELSE v.opened_at + (45 + floor(random() * 45)) * interval '1 minute' END AS closed_at,
            1 + floor(random() * 6)::int AS party,
            1 + (v.b - 1) * 4 + 1 + floor(random() * 4)::int AS staff
     FROM v, ctx`,
  ],
  // ---------- 订座 ----------
  [
    "订座（临时表）",
    `CREATE TEMP TABLE booking ON COMMIT DROP AS
     WITH r AS (
       -- 入座的：挂在对应的那次开台上。
       SELECT v.b, v.d, v.table_id, date_bin('15 minutes', v.opened_at, timestamptz '2000-01-01') AS start_at,
              CASE WHEN v.kind IN ('live', 'cleaning') THEN 'seated' ELSE 'completed' END AS status, v.id AS session_id, v.opened_at AS block_from, v.opened_at + interval '90 minutes' AS block_to
       FROM visit v WHERE v.booking
       UNION ALL
       -- 历史的取消和未到店。
       SELECT b, d, (b - 1) * ${TABLES} + 1 + floor(random() * ${TABLES})::int, pg_temp.local_at(d, 690 + (k - ${SEATED}) * 45),
              CASE WHEN k < ${SEATED} + 8 THEN 'cancelled' ELSE 'no_show' END, NULL, NULL, NULL
       FROM generate_series(1, ${BRANCHES}) b, generate_series(1, ${DAYS}) d, generate_series(${SEATED}, ${BOOKINGS - 1}) k
       UNION ALL
       -- 今晚还没到的（每张桌最多一条，和现场的占用不重叠）和今天取消的。
       SELECT b, 0, (b - 1) * ${TABLES} + t, date_bin('15 minutes', ctx.now, timestamptz '2000-01-01') + CASE WHEN t > 20 THEN interval '45 minutes' ELSE interval '135 minutes' END,
              'confirmed', NULL, NULL, NULL
       FROM generate_series(1, ${BRANCHES}) b, ctx, unnest(ARRAY[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,21,22,23,24,25]) t
       UNION ALL
       SELECT b, 0, (b - 1) * ${TABLES} + t, pg_temp.local_at(0, 1200), 'cancelled', NULL, NULL, NULL
       FROM generate_series(1, ${BRANCHES}) b, generate_series(1, 2) t
       UNION ALL
       -- 未来两周已经订出去的，越远越少。
       SELECT b, -d, (b - 1) * ${TABLES} + k % ${TABLES} + 1, pg_temp.local_at(-d, CASE WHEN k < ${TABLES} THEN 720 ELSE 1140 END), 'confirmed', NULL, NULL, NULL
       FROM generate_series(1, ${BRANCHES}) b, generate_series(1, 14) d, generate_series(0, ${BOOKINGS - 1}) k WHERE k < ${BOOKINGS} - d * 3
     )
     SELECT row_number() OVER (ORDER BY r.start_at - (1 + floor(random() * 13)) * interval '1 day', r.b)::int AS id,
            r.*, 1 + floor(power(random(), 2) * ${MEMBERS})::int AS member, 1 + floor(random() * 6)::int AS party
     FROM r`,
  ],
  [
    "开台",
    `INSERT INTO table_sessions (id, branch_id, table_id, status, party_size, opened_by, opened_at, closed_at, cleared_at, cart_version) OVERRIDING SYSTEM VALUE
     SELECT v.id, v.b, v.table_id, CASE v.kind WHEN 'live' THEN 'open' WHEN 'cleaning' THEN 'closed' ELSE 'cleared' END,
            CASE WHEN v.id % 37 = 0 THEN NULL ELSE v.party END, v.staff, v.opened_at, v.closed_at,
            CASE WHEN v.kind IN ('past', 'lunch') THEN v.closed_at + interval '5 minutes' END, 2
     FROM visit v ORDER BY v.id`,
  ],
  [
    "占桌",
    // 占用和开台同号；没入座的订座另起一段号。已经结束的一律 active = false（关台 / 取消会释放占用）。
    `INSERT INTO table_blocks (id, table_id, during, source, ref_id, active, created_at) OVERRIDING SYSTEM VALUE
     SELECT v.id, v.table_id, tstzrange(v.opened_at, v.opened_at + interval '90 minutes'),
            CASE WHEN r.id IS NULL THEN 'walk_in' ELSE 'reservation' END, coalesce(r.id, v.id), v.kind = 'live', v.opened_at
     FROM visit v LEFT JOIN booking r ON r.session_id = v.id ORDER BY v.id;
     INSERT INTO table_blocks (id, table_id, during, source, ref_id, active, created_at) OVERRIDING SYSTEM VALUE
     SELECT 1000000 + r.id, r.table_id, tstzrange(r.start_at, r.start_at + interval '100 minutes'), 'reservation', r.id, r.status = 'confirmed', r.start_at - interval '2 days'
     FROM booking r WHERE r.session_id IS NULL ORDER BY r.id;
     UPDATE table_sessions s SET block_id = s.id`,
  ],
  [
    "会员和订座",
    `INSERT INTO members (id, phone, name, locale, first_seen_at, last_seen_at) OVERRIDING SYSTEM VALUE
     SELECT member, '+658' || lpad(member::text, 7, '0'), 'Perf Guest ' || member, CASE WHEN member % 2 = 0 THEN 'en' ELSE 'zh' END,
            min(least(start_at - interval '2 days', ctx.now)), max(least(start_at - interval '1 day', ctx.now))
     FROM booking, ctx GROUP BY member ORDER BY member;
     INSERT INTO reservations (id, branch_id, guest_name, phone, party_size, start_at, end_at, status, locale, idempotency_key, session_id, note, created_at, updated_at) OVERRIDING SYSTEM VALUE
     SELECT r.id, r.b, 'Perf Guest ' || r.member, '+658' || lpad(r.member::text, 7, '0'), r.party, r.start_at, r.start_at + interval '90 minutes', r.status,
            CASE WHEN r.member % 2 = 0 THEN 'en' ELSE 'zh' END, 'perf-r-' || r.id, r.session_id, CASE WHEN r.id % 10 = 0 THEN 'window seat please' END,
            least(r.start_at - interval '2 days', ctx.now), least(r.start_at - interval '2 days', ctx.now)
     FROM booking r, ctx ORDER BY r.id`,
  ],
  // ---------- 下单 ----------
  [
    "订单行（临时表）",
    // 每次开台两批，每批 3 或 4 行。现场的第二批还没出。
    `CREATE TEMP TABLE line ON COMMIT DROP AS
     WITH batch AS (
       SELECT row_number() OVER (ORDER BY v.opened_at, v.id, seq)::int AS batch_id, v.id AS session_id, v.b, seq, v.kind, v.staff,
              least(v.opened_at + CASE seq WHEN 1 THEN interval '2 minutes' ELSE interval '20 minutes' END, ctx.now - (v.id % 12) * interval '1 minute') AS created_at,
              v.kind = 'live' AND seq = 2 AS waiting
       FROM visit v, generate_series(1, 2) seq, ctx
     )
     SELECT row_number() OVER (ORDER BY batch.batch_id, j)::int AS id, batch.*, j,
            1 + (batch.batch_id * 7 + j * 13) % 80 AS item_id,
            CASE WHEN (batch.batch_id + j) % 4 = 0 THEN 2 ELSE 1 END AS qty,
            (batch.batch_id * 4 + j) % 53 = 0 AND NOT batch.waiting AS cancelled
     FROM batch, LATERAL generate_series(1, 3 + batch.batch_id % 2) j`,
  ],
  [
    "下单批次",
    `INSERT INTO order_batches (id, branch_id, session_id, seq, idempotency_key, subtotal_cents, status, served_at, created_at, placed_by) OVERRIDING SYSTEM VALUE
     SELECT l.batch_id, l.b, l.session_id, l.seq, 'perf-b-' || l.batch_id,
            sum(l.qty * (i.price_cents + CASE WHEN i.option_groups <> '[]' AND l.j % 2 = 0 THEN 200 ELSE 0 END))::int,
            CASE WHEN l.waiting THEN 'submitted' ELSE 'served' END, CASE WHEN l.waiting THEN NULL ELSE l.created_at + interval '12 minutes' END, l.created_at,
            CASE WHEN l.batch_id % 20 = 0 THEN l.staff END
     FROM line l JOIN menu_items i ON i.id = l.item_id
     GROUP BY l.batch_id, l.b, l.session_id, l.seq, l.waiting, l.created_at, l.staff ORDER BY l.batch_id`,
  ],
  [
    "订单行",
    `INSERT INTO order_lines (id, batch_id, item_id, name, options, unit_price_cents, quantity, line_total_cents, note, served_at) OVERRIDING SYSTEM VALUE
     SELECT l.id, l.batch_id, l.item_id, i.name,
            CASE WHEN i.option_groups = '[]' THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object(
              'group', i.option_groups -> 0 -> 'name', 'option', i.option_groups -> 0 -> 'options' -> (CASE WHEN l.j % 2 = 0 THEN 1 ELSE 0 END) -> 'name',
              'priceDeltaCents', CASE WHEN l.j % 2 = 0 THEN 200 ELSE 0 END)) END,
            p.price, l.qty, p.price * l.qty, CASE WHEN l.id % 23 = 0 THEN 'less spicy' END,
            CASE WHEN l.waiting OR (l.cancelled AND l.qty = 1) THEN NULL ELSE l.created_at + interval '12 minutes' END
     FROM line l JOIN menu_items i ON i.id = l.item_id,
          LATERAL (SELECT i.price_cents + CASE WHEN i.option_groups <> '[]' AND l.j % 2 = 0 THEN 200 ELSE 0 END AS price) p
     ORDER BY l.id`,
  ],
  [
    "退菜",
    `INSERT INTO order_line_cancellations (branch_id, line_id, quantity, reason, served, cancelled_by, cancelled_at, request_key, acknowledged_at)
     SELECT l.b, l.id, 1, (ARRAY['changed_mind', 'wrong_order', 'sold_out', 'dish_problem', 'other'])[1 + l.id % 5], false, l.staff,
            l.created_at + interval '3 minutes', 'perf-c-' || l.id,
            CASE WHEN l.kind = 'live' AND l.id % 2 = 0 THEN NULL ELSE l.created_at + interval '4 minutes' END
     FROM line l WHERE l.cancelled ORDER BY l.id`,
  ],
  [
    "账单",
    `INSERT INTO bills (branch_id, session_id, order_type, table_code, status, lines, subtotal_cents, charges, total_cents, payment_method, paid_at, paid_by, created_at, updated_at)
     SELECT v.b, v.id, 'dine_in', t.code, 'paid', x.lines, x.sub,
            jsonb_build_array(
              jsonb_build_object('name', 'Service Charge', 'rateBp', 1000, 'baseCents', x.sub, 'amountCents', c.sc),
              jsonb_build_object('name', 'GST', 'rateBp', 900, 'baseCents', x.sub + c.sc, 'amountCents', c.gst)),
            x.sub + c.sc + c.gst, (ARRAY['cash', 'card', 'other'])[1 + v.id % 3], v.closed_at, v.staff, v.closed_at, v.closed_at
     FROM visit v
     JOIN dining_tables t ON t.id = v.table_id
     JOIN (
       SELECT l.session_id, sum(ol.unit_price_cents * r.n)::int AS sub,
              jsonb_agg(jsonb_build_object('batchSeq', l.seq, 'name', ol.name, 'options', ol.options, 'unitPriceCents', ol.unit_price_cents,
                                           'quantity', r.n, 'lineTotalCents', ol.unit_price_cents * r.n, 'note', ol.note) ORDER BY ol.id) AS lines
       FROM line l JOIN order_lines ol ON ol.id = l.id, LATERAL (SELECT ol.quantity - CASE WHEN l.cancelled THEN 1 ELSE 0 END AS n) r
       WHERE r.n > 0 GROUP BY l.session_id
     ) x ON x.session_id = v.id,
     LATERAL (SELECT (x.sub * 1000 + 5000) / 10000 AS sc) s,
     LATERAL (SELECT s.sc AS sc, ((x.sub + s.sc) * 900 + 5000) / 10000 AS gst) c
     WHERE v.kind IN ('past', 'lunch') ORDER BY v.closed_at`,
  ],
  [
    "打烊后收款、核销、更正付款方式",
    // 日结要处理的边角：约 1% 的账单在过了午夜才付（算前一个营业日），少量欠款关台和付款方式更正。
    `UPDATE bills b SET paid_at = x.at, created_at = x.at, updated_at = x.at
       FROM (SELECT b2.id, (((b2.paid_at AT TIME ZONE ctx.tz)::date + 1)::timestamp + (b2.id % 110) * interval '1 minute') AT TIME ZONE ctx.tz AS at
             FROM bills b2, ctx WHERE b2.id % 97 = 0 AND (b2.paid_at AT TIME ZONE ctx.tz)::date < ctx.today - 1) x
       WHERE x.id = b.id;
     UPDATE table_sessions s SET closed_at = b.paid_at, cleared_at = b.paid_at + interval '5 minutes'
       FROM bills b WHERE b.session_id = s.id AND b.id % 97 = 0 AND s.closed_at < b.paid_at;
     INSERT INTO unpaid_closures (branch_id, session_id, table_code, closed_at, closed_by, subtotal_cents, total_cents)
       SELECT branch_id, session_id, table_code, paid_at, paid_by, subtotal_cents, total_cents FROM bills WHERE id % 211 = 0 ORDER BY paid_at;
     DELETE FROM bills WHERE id % 211 = 0;
     INSERT INTO bill_method_changes (bill_id, from_method, to_method, changed_by, changed_at, request_key)
       SELECT id, CASE payment_method WHEN 'cash' THEN 'card' ELSE 'cash' END, payment_method, paid_by, paid_at + interval '5 minutes', 'perf-m-' || id
       FROM bills WHERE id % 101 = 0 ORDER BY paid_at`,
  ],
  // ---------- 现场：购物车、桌边请求、候位、通知 ----------
  [
    "购物车和桌边请求",
    `INSERT INTO cart_lines (session_id, item_id, options, quantity, client_key)
     SELECT v.id, 1 + (v.id + j * 7) % 80 / 3 * 3 + 1, '{}', 1, 'perf-cart-' || v.id || '-' || j
     FROM visit v, generate_series(1, 3) j WHERE v.kind = 'live' AND v.id % 2 = 0;
     INSERT INTO service_requests (branch_id, session_id, kind, created_at, resolved_at, resolution, resolved_by)
     SELECT v.b, v.id, (ARRAY['water', 'help', 'bill'])[1 + v.id % 3], v.opened_at + interval '15 minutes', v.opened_at + interval '18 minutes', 'done', v.staff
     FROM visit v WHERE v.kind <> 'live' ORDER BY v.opened_at;
     INSERT INTO service_requests (branch_id, session_id, kind, created_at)
     SELECT v.b, v.id, (ARRAY['water', 'help', 'bill'])[1 + v.table_id % 3], ctx.now - interval '3 minutes'
     FROM visit v, ctx WHERE v.kind = 'live' AND v.n % 4 = 0`,
  ],
  [
    "候位",
    `INSERT INTO waitlist_entries (branch_id, business_date, name, party_size, phone, status, quoted_minutes, client_key, closed_at, created_at, updated_at)
     SELECT b, ctx.today - d, 'Anonymised', 1 + k % 6, NULL, CASE WHEN k % 3 = 0 THEN 'left' ELSE 'seated' END, 20,
            'perf-w-' || b || '-' || d || '-' || k, pg_temp.local_at(d, 1170 + k), pg_temp.local_at(d, 1140 + k), pg_temp.local_at(d, 1170 + k)
     FROM generate_series(1, ${BRANCHES}) b, generate_series(1, ${DAYS}) d, generate_series(1, ${WAITS}) k, ctx
     ORDER BY d DESC, k;
     INSERT INTO waitlist_entries (branch_id, business_date, name, party_size, phone, status, quoted_minutes, client_key, closed_at, created_at)
     SELECT b, ctx.today, 'Perf Walk-in ' || k, 1 + k % 6, CASE WHEN k <= 6 THEN '+658999' || lpad((b * 100 + k)::text, 4, '0') END,
            CASE WHEN k <= 6 THEN 'waiting' ELSE 'seated' END, 25, 'perf-w-' || b || '-0-' || k, CASE WHEN k > 6 THEN ctx.now END, ctx.now - (15 - k) * interval '2 minutes'
     FROM generate_series(1, ${BRANCHES}) b, generate_series(1, 10) k, ctx`,
  ],
  [
    "通知",
    `INSERT INTO notification_outbox (channel, recipient, template, locale, params, dedupe_key, status, attempts, next_attempt_at, sent_at, provider_message_id, created_at, updated_at)
     SELECT 'whatsapp', r.phone, 'reservation_' || e.what, r.locale,
            jsonb_build_object('guestName', r.guest_name, 'branchName', 'Perf Branch ' || r.branch_id, 'startAt', r.start_at, 'timeZone', ctx.tz, 'partySize', r.party_size, 'publicCode', r.public_code),
            'reservation:' || r.id || ':' || e.what, 'sent', 1, r.created_at, r.created_at, 'perf-' || r.id || '-' || e.what, r.created_at, r.created_at
     FROM reservations r, ctx, LATERAL (VALUES ('confirmed'), (CASE WHEN r.status = 'cancelled' THEN 'cancelled' END)) e(what)
     WHERE e.what IS NOT NULL ORDER BY r.created_at, r.id;
     UPDATE notification_outbox SET status = 'pending', attempts = 0, sent_at = NULL, provider_message_id = NULL, next_attempt_at = now()
     WHERE id IN (SELECT id FROM notification_outbox ORDER BY id DESC LIMIT 200)`,
  ],
  [
    "序列",
    `DO $$ DECLARE r record; BEGIN
       FOR r IN SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'id' AND is_identity = 'YES' LOOP
         EXECUTE format('SELECT setval(pg_get_serial_sequence(%L, ''id''), coalesce(max(id), 1)) FROM %I', r.table_name, r.table_name);
       END LOOP;
     END $$`,
  ],
];

const client = new pg.Client({ connectionString: url });
await client.connect();
const started = Date.now();
try {
  await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
  await client.query("BEGIN");
  await client.query("SELECT setseed(0.42)");
  for (const [label, text] of statements) {
    const t = Date.now();
    await client.query(text);
    console.log(`${label}（${((Date.now() - t) / 1000).toFixed(1)}s）`);
  }
  await client.query("COMMIT");
  await client.query("VACUUM ANALYZE");
  const { rows } = await client.query<{ table: string; rows: string; size: string }>(
    `SELECT c.relname AS table, c.reltuples::bigint AS rows, pg_size_pretty(pg_total_relation_size(c.oid)) AS size
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.reltuples > 0 ORDER BY c.reltuples DESC`,
  );
  console.table(rows);
  console.log(`完成：${dbName}，门店时区 ${TZ}，共 ${((Date.now() - started) / 1000).toFixed(0)}s`);
} finally {
  await client.end();
}
