// privacy 模块的逻辑出口：个人数据处理（M6.3，新加坡 PDPA，决定 D24）和审计日志。界面从 "@/modules/privacy/components" 导入。
// 依赖方向：privacy → auth / members / reservation / notifications（把各模块自己的清理函数串在一个事务里）；没有任何模块依赖 privacy（页面除外）。
export { anonymiseMemberAction, type AnonymiseActionResult } from "./actions";
export { anonymiseMemberData, type AnonymiseResult } from "./anonymise";
