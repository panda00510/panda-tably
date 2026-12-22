export const STAFF_PAGE_SIZE = 50;

/** 账号列表的搜索和分页。账号一次性发给浏览器（几百个以内），在本地筛。 */
export function pageOfStaff<T extends { name: string; email: string; branchName: string | null }>(rows: T[], query: string, page: number) {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = words.length
    ? rows.filter((r) => {
        const text = `${r.name} ${r.email} ${r.branchName ?? ""}`.toLocaleLowerCase();
        return words.every((w) => text.includes(w));
      })
    : rows;
  const pages = Math.max(1, Math.ceil(matches.length / STAFF_PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pages);
  return { rows: matches.slice((current - 1) * STAFF_PAGE_SIZE, current * STAFF_PAGE_SIZE), total: matches.length, page: current, pages };
}
