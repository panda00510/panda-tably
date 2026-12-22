import { randomUUID } from "node:crypto";

export type OutboundMessage = {
  /** E.164 手机号。 */
  to: string;
  /** 渲染好的纯文本。模板消息不用它（只给日志适配器看）；Cloud API 适配器绝不把它当自由文本发出去。 */
  text: string;
  template: string;
  locale: string;
  /** 模板消息的正文变量，按 Meta 模板里 {{1}} {{2}} … 的顺序（见 templates.ts 的 templateBodyParams）。 */
  bodyParams: string[];
  /** 同一条通知重试时不变；真实渠道应把它当幂等键用，worker 崩在「已发出、未回写」之间时才不会重复发。 */
  idempotencyKey: string;
};

/**
 * WhatsApp 投递适配器。真实实现（Cloud API / BSP）以后按这个接口接入，worker 不用改。
 * 约定：成功返回渠道的消息 id；可重试的失败（超时、5xx、限流）直接 throw Error；
 * 重试也没用的失败（号码无 WhatsApp、模板被拒）throw PermanentDeliveryError，直接进 dead。
 * 适配器自己负责请求超时（worker 也有一道兜底超时）。
 */
export interface WhatsAppAdapter {
  send(message: OutboundMessage): Promise<{ providerMessageId: string }>;
}

export class PermanentDeliveryError extends Error {}

const maskPhone = (p: string) => `***${p.slice(-4)}`;

/** 本期的适配器：只打日志，不发任何东西。日志里不放手机号全号和正文（含客人姓名）。 */
export const logAdapter: WhatsAppAdapter = {
  async send(m) {
    console.info(`[whatsapp:log] to=${maskPhone(m.to)} template=${m.template} locale=${m.locale} chars=${m.text.length}`);
    return { providerMessageId: `log-${randomUUID()}` };
  },
};
