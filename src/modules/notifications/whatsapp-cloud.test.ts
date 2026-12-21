import { describe, expect, test } from "vitest";
import { PermanentDeliveryError, type OutboundMessage } from "./adapter";
import { renderMessage, templateBodyParams, TEMPLATE_NAMES, type TemplateName } from "./templates";
import { createCloudApiAdapter, type CloudApiConfig } from "./whatsapp-cloud";

const TOKEN = "EAAtok-secret-value-1234567890";
const cfg: CloudApiConfig = {
  accessToken: TOKEN,
  phoneNumberId: "123456",
  apiVersion: "v27.0",
  templates: { reservation_confirmed: "tably_confirmed", reservation_rescheduled: "tably_rescheduled", reservation_cancelled: "tably_cancelled" },
  languages: { en: "en", zh: "zh_CN" },
};
const params = { guestName: "Alex", branchName: "Chinatown", startAt: "2026-12-18T11:00:00.000Z", timeZone: "Asia/Singapore", partySize: 4, publicCode: "0123456789abcdef01234567", confirmUrl: "https://tably.example.com/book/r/0123456789abcdef01234567" };
const PHONE = "+6591234567";
const message = (template: TemplateName, locale = "en"): OutboundMessage => ({
  to: PHONE,
  text: renderMessage(template, locale, params),
  template,
  locale,
  bodyParams: templateBodyParams(template, locale, params),
  idempotencyKey: "k",
});
const reply = (status: number, json: unknown): typeof fetch => async () => new Response(JSON.stringify(json), { status });
const rejection = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("expected the send to fail");
    },
    (e: Error) => e,
  );
const failure = (status: number, json: unknown, m = message("reservation_confirmed")) => rejection(createCloudApiAdapter(cfg, reply(status, json)).send(m));

async function capture(m: OutboundMessage, config = cfg) {
  let seen: { url: string; init: RequestInit } | undefined;
  const adapter = createCloudApiAdapter(config, async (url, init) => {
    seen = { url: String(url), init: init! };
    return new Response(JSON.stringify({ messages: [{ id: "wamid.ABC" }] }), { status: 200 });
  });
  const res = await adapter.send(m);
  return { res, seen: seen!, body: seen ? JSON.parse(seen.init.body as string) : undefined };
}

describe("createCloudApiAdapter: request shape", () => {
  test("posts a template message with the bearer token, digits-only recipient and ordered body parameters", async () => {
    const { res, seen, body } = await capture(message("reservation_confirmed"));
    expect(res).toEqual({ providerMessageId: "wamid.ABC" });
    expect(seen.url).toBe("https://graph.facebook.com/v27.0/123456/messages");
    expect((seen.init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect(body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "6591234567",
      type: "template",
      template: {
        name: "tably_confirmed",
        language: { code: "en" },
        components: [{ type: "body", parameters: ["Alex", "Chinatown", expect.stringMatching(/7:00\s?pm/i), "4", params.confirmUrl].map((text) => ({ type: "text", text })) }],
      },
    });
  });

  test("never sends free text: no text field, whatever the notification type", async () => {
    for (const t of TEMPLATE_NAMES) {
      const { body } = await capture(message(t));
      expect(body.type).toBe("template");
      expect(body).not.toHaveProperty("text");
      expect(JSON.stringify(body)).not.toContain("See you then");
    }
  });

  test("each notification type uses its own template name and parameter count; the cancelled one has no link", async () => {
    const counts: Record<TemplateName, number> = { reservation_confirmed: 5, reservation_rescheduled: 5, reservation_cancelled: 3 };
    for (const t of TEMPLATE_NAMES) {
      const { body } = await capture(message(t));
      expect(body.template.name).toBe(cfg.templates[t]);
      expect(body.template.components[0].parameters).toHaveLength(counts[t]);
    }
  });

  test("guest locale maps to the Meta language code (en, zh_CN) and the date is rendered in that language", async () => {
    const en = (await capture(message("reservation_confirmed", "en"))).body.template;
    const zh = (await capture(message("reservation_confirmed", "zh"))).body.template;
    expect([en.language.code, zh.language.code]).toEqual(["en", "zh_CN"]);
    expect(zh.components[0].parameters[2].text).toMatch(/19:00/);
    expect(en.components[0].parameters[2].text).not.toBe(zh.components[0].parameters[2].text);
  });

  test("the language mapping can be overridden, and an unknown stored locale falls back to en", async () => {
    const custom = { ...cfg, languages: { en: "en_GB", zh: "zh_HK" } };
    expect((await capture(message("reservation_confirmed", "zh"), custom)).body.template.language.code).toBe("zh_HK");
    expect((await capture({ ...message("reservation_confirmed", "en"), locale: "ms" }, custom)).body.template.language.code).toBe("en_GB");
  });

  test("a type without a configured template is only logged: no request is made, nothing is sent", async () => {
    let calls = 0;
    const adapter = createCloudApiAdapter({ ...cfg, templates: { reservation_confirmed: "tably_confirmed" } }, async () => (calls++, new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }))));
    const res = await adapter.send(message("reservation_cancelled"));
    expect(calls).toBe(0);
    expect(res.providerMessageId).toMatch(/^log-/);
    await adapter.send(message("reservation_confirmed"));
    expect(calls).toBe(1);
  });

  test("a template without variables does not send an empty body component", async () => {
    const { body } = await capture({ ...message("reservation_cancelled"), bodyParams: [] });
    expect(body.template).not.toHaveProperty("components");
  });
});

describe("templateBodyParams", () => {
  test("squeezes newlines / long runs of spaces (Meta rejects them) and never returns an empty parameter", () => {
    const [name, branch] = templateBodyParams("reservation_cancelled", "en", { ...params, guestName: "A\nlex \t  B", branchName: "   " });
    expect([name, branch]).toEqual(["A lex B", "-"]);
  });

  test("a missing confirmation link is a permanent failure for the real channel only (the log adapter does not care)", async () => {
    const { confirmUrl, ...noLink } = params;
    void confirmUrl;
    expect(templateBodyParams("reservation_confirmed", "en", noLink)).toEqual(["Alex", "Chinatown", expect.any(String), "4", ""]);
    expect(templateBodyParams("reservation_cancelled", "en", noLink)).toHaveLength(3);
    let calls = 0;
    const adapter = createCloudApiAdapter(cfg, async () => (calls++, new Response("{}")));
    for (const t of ["reservation_confirmed", "reservation_rescheduled"] as const) {
      const err = await rejection(adapter.send({ ...message(t), bodyParams: templateBodyParams(t, "zh", noLink) }));
      expect(err).toBeInstanceOf(PermanentDeliveryError);
      expect(err.message).toContain("APP_URL");
    }
    expect(calls).toBe(0);
  });
});

describe("createCloudApiAdapter: error classification", () => {
  const permanent: [string, number, number, RegExp][] = [
    ["template not found / not approved", 404, 132001, /template missing \/ not approved/],
    ["template parameter count mismatch", 400, 132000, /parameters mismatch/],
    ["template paused", 400, 132015, /template/],
    ["outside the 24h window", 400, 131047, /24h window/],
    ["invalid / non-WhatsApp number", 400, 131026, /recipient not reachable/],
    ["recipient not in the test allow list", 400, 131030, /recipient not reachable/],
    ["other 4xx without a known code", 400, 100, /request rejected/],
  ];
  test.each(permanent)("%s is permanent", async (_n, status, code, label) => {
    const err = await failure(status, { error: { code, message: "boom" } });
    expect(err).toBeInstanceOf(PermanentDeliveryError);
    expect(err.message).toMatch(label);
    expect(err.message).toContain(`code ${code}`);
    expect(err.message).toContain("tably_confirmed/en");
  });

  const retryable: [string, number, number | undefined, RegExp][] = [
    ["throughput rate limit (HTTP 400)", 400, 130429, /rate limited/],
    ["pair rate limit", 400, 131056, /rate limited/],
    ["HTTP 429", 429, undefined, /rate limited/],
    ["expired token (190)", 401, 190, /authentication/],
    ["forbidden", 403, undefined, /authentication/],
    ["permission error (HTTP 400)", 400, 10, /authentication/],
    ["server error code", 400, 131000, /server error/],
    ["HTTP 500", 500, undefined, /server error/],
    ["HTTP 503", 503, undefined, /server error/],
  ];
  test.each(retryable)("%s is retryable", async (_n, status, code, label) => {
    const err = await failure(status, { error: { ...(code === undefined ? {} : { code }), message: "x" } });
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PermanentDeliveryError);
    expect(err.message).toMatch(label);
  });

  test("a non-JSON error body and network failures do not crash the classification", async () => {
    const html = await rejection(createCloudApiAdapter(cfg, async () => new Response("<html>bad gateway</html>", { status: 502 })).send(message("reservation_confirmed")));
    expect(html).not.toBeInstanceOf(PermanentDeliveryError);
    expect(html.message).toContain("502");
    const net = await rejection(
      createCloudApiAdapter(cfg, async () => {
        throw new TypeError(`fetch failed for https://graph.facebook.com/v27.0/123456/messages with ${TOKEN}`);
      }).send(message("reservation_confirmed")),
    );
    expect(net).not.toBeInstanceOf(PermanentDeliveryError);
    expect(net.message).toBe("WhatsApp network error: TypeError");
  });

  test("a 200 without a message id is a retryable failure", async () => {
    await expect(createCloudApiAdapter(cfg, reply(200, {})).send(message("reservation_confirmed"))).rejects.toThrow("no message id");
  });

  test("last_error never contains the access token or the recipient's number, even if Meta echoes them", async () => {
    const echo = `Invalid parameter for +6591234567 / 6591234567 with token ${TOKEN} and EAAanotherTokenValueXYZ123 and 65 9876 5432`;
    for (const [status, code] of [[400, 131026], [401, 190], [400, 100], [500, 131000]] as const) {
      const err = await failure(status, { error: { code, message: echo, error_data: { details: echo } } });
      expect(err.message).not.toContain(TOKEN);
      expect(err.message).not.toContain("EAAanother");
      expect(err.message).not.toContain("6591234567");
      expect(err.message).not.toMatch(/\d{7,}/);
      expect(err.message.length).toBeLessThan(400);
    }
  });
});
