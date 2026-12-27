// 员工订座面板和候位登记表单里还没提交完的内容：登录过期会被送去登录页，回来要能接着填。
// 只存本标签页（sessionStorage，关掉就没了）。scope = 员工 id + 门店 id，换账号、换门店读不到别人的。
// 订上 / 存上、或员工主动返回后清掉。

export type DraftKind = "new" | "edit" | "wait";

const keyOf = (scope: string, kind: DraftKind) => `staff-draft:${scope}:${kind}`;

export function readDraft<T>(scope: string, kind: DraftKind): T | null {
  try {
    return JSON.parse(sessionStorage.getItem(keyOf(scope, kind)) ?? "null") as T | null;
  } catch {
    return null;
  }
}

export function writeDraft(scope: string, kind: DraftKind, value: object | null): void {
  try {
    if (value) sessionStorage.setItem(keyOf(scope, kind), JSON.stringify(value));
    else sessionStorage.removeItem(keyOf(scope, kind));
  } catch {} // 存不进去（隐私模式）：和没有草稿一样
}

export type EditDraftRef = { id: number };

/** 修改面板的草稿只清自己那条预订的。 */
export function clearEditDraft(scope: string, id: number): void {
  if (readDraft<EditDraftRef>(scope, "edit")?.id === id) writeDraft(scope, "edit", null);
}
