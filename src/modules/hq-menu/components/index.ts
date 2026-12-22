// hq-menu 模块的界面出口，只给页面用。
export { ItemArchiveToggle, ItemEditor, type ItemEditorInitial, type ItemPayload } from "./item-editor";
export { MenuBoard, type BoardCategory, type BoardItem, type MenuBoardActions } from "./menu-board";
export { MissingTranslations } from "./missing-translations";
export { BranchMenuBoard, type BranchMenuActions, type BranchMenuRow, type BranchMenuSection } from "./branch-menu-board";
export { DishTagList } from "./dish-tags";
// 客户端组件（含其他模块的食客页）需要的纯数据和纯函数，从这里拿，不要从逻辑出口拿（那边带数据库）。
export { DISH_PHOTO_ASPECT } from "../photo";
export { allergenText, ALLERGENS, DIET_TAGS, dishTagLabels, SPICE_LEVELS } from "../tags";
