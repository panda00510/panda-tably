// 员工后台有哪些页面、谁看得到、用什么词能搜到。纯数据，侧栏、底部 Tab、⌘K 和测试共用。
import { Armchair, CalendarClock, CalendarDays, CalendarOff, ChefHat, Clock, LayoutDashboard, LayoutGrid, ListChecks, Percent, Receipt, Plus, Printer, Store, UserCog, UtensilsCrossed, Users, type LucideIcon } from "lucide-react";
import type { StaffRole } from "@/modules/auth";

// 当前所在的工作区：总部，或某家门店。由地址决定，刷新、分享链接都不会丢。
export type Workspace = { kind: "hq" } | { kind: "branch"; id: number };
export function workspaceOf(pathname: string): Workspace {
  const id = pathname.match(/^\/branch\/(\d+)/)?.[1];
  return id ? { kind: "branch", id: Number(id) } : { kind: "hq" };
}

export type NavLabel =
  | "dashboard" | "branches" | "menu" | "members" | "staff"
  | "overview" | "reservations" | "kitchen" | "closing"
  | "openingHours" | "specialDates" | "bookingRules" | "tables" | "taxRules" | "setup"
  | "newBranch" | "newDish" | "qrCodes";
export type NavSectionTitle = "sectionManagement" | "sectionOperations" | "sectionBooking" | "sectionSetup";

/** match：哪些地址算「在这一项里」（例如总部的新建 / 编辑门店页都高亮「门店」）。 */
export type NavItem = { href: string; label: NavLabel; icon: LucideIcon; match: (path: string) => boolean };
export type NavSection = { title: NavSectionTitle; items: NavItem[] };

const exact = (href: string, label: NavLabel, icon: LucideIcon): NavItem => ({ href, label, icon, match: (p) => p === href });
const under = (href: string, label: NavLabel, icon: LucideIcon): NavItem => ({ href, label, icon, match: (p) => p === href || p.startsWith(`${href}/`) });

/** 侧栏。顺序按使用频率：现场操作在前，设置在后；做好一个页面就在这里加一项。 */
export function navSections(ws: Workspace, role: StaffRole): NavSection[] {
  if (ws.kind === "hq") {
    if (role !== "hq_admin") return [];
    return [
      {
        title: "sectionManagement",
        items: [
          exact("/hq", "dashboard", LayoutDashboard),
          under("/hq/branches", "branches", Store),
          under("/hq/menu", "menu", UtensilsCrossed),
          under("/hq/members", "members", Users),
          under("/hq/staff", "staff", UserCog),
        ],
      },
    ];
  }
  const base = `/branch/${ws.id}`;
  const sections: NavSection[] = [
    {
      title: "sectionOperations",
      items: [
        exact(base, "overview", LayoutGrid),
        // 预订管理、出单、估清都是现场操作，本店所有员工都能进；菜单页的上下架开关只对经理显示。
        exact(`${base}/reservations`, "reservations", CalendarDays),
        exact(`${base}/kitchen`, "kitchen", ChefHat),
        exact(`${base}/menu`, "menu", UtensilsCrossed),
      ],
    },
  ];
  // 日结和设置类页面只给分店经理及以上（和 proxy 的权限规则一致）。
  if (role !== "branch_staff") {
    sections[0]!.items.push(exact(`${base}/closing`, "closing", Receipt));
    sections.push(
      {
        title: "sectionBooking",
        items: [
          exact(`${base}/settings/hours`, "openingHours", Clock),
          exact(`${base}/settings/special-dates`, "specialDates", CalendarOff),
          exact(`${base}/settings/booking-rules`, "bookingRules", CalendarClock),
        ],
      },
      {
        title: "sectionSetup",
        items: [
          under(`${base}/settings/tables`, "tables", Armchair),
          exact(`${base}/settings/tax`, "taxRules", Percent),
          exact(`${base}/settings/staff`, "staff", UserCog),
          exact(`${base}/settings/setup`, "setup", ListChecks),
        ],
      },
    );
  }
  return sections;
}

/** 不在侧栏里、但 ⌘K 能直达的页面。 */
export function extraPages(ws: Workspace, role: StaffRole): NavItem[] {
  if (ws.kind === "hq") return role === "hq_admin" ? [exact("/hq/branches/new", "newBranch", Plus), exact("/hq/menu/items/new", "newDish", Plus)] : [];
  return role === "branch_staff" ? [] : [exact(`/branch/${ws.id}/settings/tables/qr`, "qrCodes", Printer)];
}

/** 中英文都能搜到：当前语种的名字之外，再认这些词。测试保证两种语言的菜单名都在里面。 */
export const SEARCH_WORDS: Record<NavLabel, string> = {
  dashboard: "dashboard overview revenue reports 总览 经营看板 营业额 报表 总部",
  branches: "branches stores outlets 门店 分店",
  menu: "menu dishes items sold out 菜单 菜品 估清 售罄",
  members: "members guests customers 会员 客人",
  staff: "staff accounts users password 员工账号 密码",
  overview: "floor tables board 桌态 看板 现场 开台",
  reservations: "reservations bookings waitlist 订座管理 预订 订座 排队 候位",
  kitchen: "kitchen orders tickets 出单 厨房 后厨 吧台",
  closing: "daily closing end of day cash up takings payments 日结 打烊 对账 现金 收款",
  openingHours: "opening hours business time 营业时间 营业时段",
  specialDates: "special dates holidays closed 特殊日期 节假日 休息",
  bookingRules: "booking rules reservation settings 订座规则 预订规则 时段",
  tables: "tables & qr floor plan areas seats 桌台与二维码 平面图 区域 座位",
  taxRules: "tax & service charge gst 税费 税率 服务费 消费税",
  setup: "opening checklist setup getting started 开店清单 开店准备",
  newBranch: "new branch add store 新建门店 开新店",
  newDish: "new dish add item 新建菜品 加菜",
  qrCodes: "print qr codes 打印二维码 二维码 打印 桌牌",
};

/** 每个词都要出现在名字、分组（门店名）或关键词里。 */
export function matchesQuery(query: string, ...texts: (string | undefined)[]): boolean {
  const haystack = texts.filter(Boolean).join(" ").toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every((w) => haystack.includes(w));
}
