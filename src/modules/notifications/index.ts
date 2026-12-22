// notifications 模块的唯一对外出口。其他模块只能从 "@/modules/notifications" 导入这里列出的东西。
export { logAdapter, PermanentDeliveryError, type OutboundMessage, type WhatsAppAdapter } from "./adapter";
export {
  anonymiseNotificationsByRecipient,
  backoffMs,
  enqueueNotification,
  MAX_ATTEMPTS,
  processDueNotifications,
  recordProviderStatus,
  type EnqueueInput,
  type Executor,
  type ProcessResult,
  type ProviderStatus,
} from "./service";
export { renderMessage, TEMPLATE_NAMES, templateBodyParams, type TemplateName, type TemplateParams } from "./templates";
export {
  answerHandshake,
  applyStatusCallback,
  authorizeWebhook,
  checkWebhookAuth,
  inboundStatusSchema,
  isWebhookConfigured,
  readBodyCapped,
  SIGNATURE_HEADER,
  verifySignature,
  WEBHOOK_SECRET_HEADER,
  type WebhookGate,
} from "./webhook";
export { createCloudApiAdapter, type CloudApiConfig } from "./whatsapp-cloud";
export { canSendWhatsApp, runWorker, selectAdapter, type WorkerOptions } from "./worker";
