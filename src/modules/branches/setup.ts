// 开店清单：一家门店要能接单，这几步得做完。纯函数，和数据库无关；事实由调用方从真实数据里查。

/** 按建议的先后顺序。 */
export const SETUP_STEPS = ["hours", "tables", "menu", "rules", "tax", "staff", "qr"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupFacts = Record<SetupStep, boolean>;

export type SetupProgress = {
  steps: { id: SetupStep; done: boolean }[];
  done: number;
  total: number;
  /** 第一个还没做的步骤；全做完是 null。 */
  next: SetupStep | null;
};

export function setupProgress(facts: SetupFacts): SetupProgress {
  const steps = SETUP_STEPS.map((id) => ({ id, done: facts[id] }));
  return { steps, done: steps.filter((s) => s.done).length, total: steps.length, next: steps.find((s) => !s.done)?.id ?? null };
}

/**
 * 食客现在能不能在线订到这家店：有营业时间（每周的，或今天起某个特殊日期开门），而且有能用的桌。
 * 和菜单、税费无关：那两样影响点单和结账，不影响订座。
 */
export const canBeBooked = (f: { weeklyPeriods: number; openSpecialDates: number; activeTables: number }) =>
  (f.weeklyPeriods > 0 || f.openSpecialDates > 0) && f.activeTables > 0;
