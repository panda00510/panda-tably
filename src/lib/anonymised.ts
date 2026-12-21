// 匿名化（PDPA，M6.3）用到的固定占位值。客户端和服务端都要认得它们，所以放在不依赖任何模块的 lib 里。

/** 匿名化后写进姓名栏的固定占位（库里不分语种；界面上的「已匿名」徽章按当前语种显示）。 */
export const ANONYMISED_NAME = "Anonymised";

/** 墓碑手机号的前缀。它不是合法的 E.164，所以不会被当成可发送的号码，也不会和任何真实号码相等。 */
const TOMBSTONE_PREFIX = "anon:";

/** 某个会员匿名化后的手机号：每个会员各有一个，满足 (品牌, 手机号) 唯一，且和任何真实号码都对不上。 */
export const anonymisedPhone = (memberId: number) => `${TOMBSTONE_PREFIX}${memberId}`;

export const isAnonymisedPhone = (phone: string) => phone.startsWith(TOMBSTONE_PREFIX);
