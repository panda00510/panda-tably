// branches 模块的唯一对外出口。其他模块只能从 "@/modules/branches" 导入这里列出的东西。
export {
  createBranch,
  createBranchSchema,
  currentBusinessDate,
  getBusinessDays,
  getActiveBranchBySlug,
  getBranch,
  getBrandSettings,
  getOpenIntervals,
  getOpenIntervalsByDate,
  getWeeklyHours,
  isBranchOpenAt,
  isStillOpen,
  listBranches,
  listSpecialDates,
  lockBranch,
  replaceSpecialDates,
  replaceWeeklyHours,
  setBranchActive,
  SlugTakenError,
  updateBranch,
  updateBranchSchema,
  type Branch,
  type BrandSettings,
} from "./service";
export {
  businessDays,
  CLOSING_GRACE_HOURS,
  findOverlap,
  isOpenAt,
  openIntervalsOn,
  resolveOpenIntervals,
  specialDatesSchema,
  weeklyHoursSchema,
  type BusinessDay,
  type DayPeriod,
  type OpenInterval,
  type SpecialDate,
  type WeeklyPeriod,
} from "./hours";
export { seedBranches } from "./seed";
export {
  BRANCH_FIELDS,
  branchFormError,
  branchInputFromForm,
  type BranchField,
  type BranchFieldError,
  type BranchFormState,
} from "./form-state";
// 开店清单（M7.6）。
export { canBeBooked, SETUP_STEPS, setupProgress, type SetupFacts, type SetupProgress, type SetupStep } from "./setup";
export { getSetupState, markSetup, type SetupMark, type SetupState } from "./setup-state";
