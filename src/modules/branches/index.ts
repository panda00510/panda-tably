// branches 模块的唯一对外出口。其他模块只能从 "@/modules/branches" 导入这里列出的东西。
export {
  createBranch,
  createBranchSchema,
  getActiveBranchBySlug,
  getBranch,
  getBrandSettings,
  getOpenIntervals,
  getWeeklyHours,
  isBranchOpenAt,
  listBranches,
  listSpecialDates,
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
  findOverlap,
  isOpenAt,
  openIntervalsOn,
  specialDatesSchema,
  weeklyHoursSchema,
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
