// members 模块的逻辑出口：跨店会员（M5.1）。界面从 "@/modules/members/components" 导入。
// 依赖方向：reservation → members（订座时 upsert）。members 不导入 reservation；到店 / no-show / 消费统计由 reservation 提供，页面（app 层）把两边拼起来。
export { anonymiseMember, getMember, getMemberByPhone, listMembers, maskPhone, PAGE_SIZE, upsertMember, type Executor, type Member, type MemberPage, type UpsertMemberInput } from "./service";
