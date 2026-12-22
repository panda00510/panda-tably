import { describe, expect, test } from "vitest";
import { EnvError, getEnv } from "./env";

const DB = "postgres://user:pw@localhost:5432/db";
const SECRET = "0123456789abcdef-secret";
const prod = { NODE_ENV: "production", DATABASE_URL: DB, APP_URL: "https://book.example.com" };

const problemsOf = (source: Record<string, string>) => {
  try {
    getEnv(source);
  } catch (e) {
    expect(e).toBeInstanceOf(EnvError);
    return (e as EnvError).problems;
  }
  throw new Error("expected EnvError");
};

describe("getEnv", () => {
  test("a minimal dev config is valid and gets defaults", () => {
    const env = getEnv({ DATABASE_URL: DB });
    expect(env).toMatchObject({ NODE_ENV: "development", WORKER_POLL_INTERVAL_MS: 5000, WORKER_BATCH_SIZE: 20, WHATSAPP_API_VERSION: "v27.0" });
    expect(env.APP_URL).toBeUndefined();
  });

  test("missing DATABASE_URL names the variable", () => {
    expect(problemsOf({})).toEqual([{ name: "DATABASE_URL", message: "未设置" }]);
  });

  test("blank values count as unset; APP_URL loses trailing slashes", () => {
    const env = getEnv({ DATABASE_URL: DB, APP_URL: "https://x.example.com//", WHATSAPP_WEBHOOK_SECRET: "  ", WORKER_BATCH_SIZE: "" });
    expect(env.APP_URL).toBe("https://x.example.com");
    expect(env.WHATSAPP_WEBHOOK_SECRET).toBeUndefined();
    expect(env.WORKER_BATCH_SIZE).toBe(20);
  });

  test("lists every problem at once and never echoes a value", () => {
    const err = (() => {
      try {
        getEnv({ DATABASE_URL: "mysql://u:hunter2-password@h/db", WHATSAPP_WEBHOOK_SECRET: "short-secret", WORKER_BATCH_SIZE: "0" });
      } catch (e) {
        return e as EnvError;
      }
      throw new Error("expected EnvError");
    })();
    expect(err.problems.map((p) => p.name).sort()).toEqual(["DATABASE_URL", "WHATSAPP_WEBHOOK_SECRET", "WORKER_BATCH_SIZE"]);
    expect(err.message).toContain("DATABASE_URL");
    expect(err.message).not.toContain("hunter2");
    expect(err.message).not.toContain("short-secret");
  });

  test("ALLOW_LAN_HTTP (pnpm local --lan) accepts http only on a private address", () => {
    const lan = (APP_URL: string, ALLOW_LAN_HTTP = "1") => () => getEnv({ ...prod, APP_URL, ALLOW_LAN_HTTP });
    for (const url of ["http://192.168.1.20:3100", "http://10.0.0.7:3100", "http://172.20.10.2:3100"]) expect(lan(url)().APP_URL).toBe(url);
    expect(lan("http://192.168.1.20:3100", "")).toThrow(/APP_URL/);
    for (const url of ["http://book.example.com", "http://8.8.8.8:3100", "http://192.168.1.20.evil.example", "http://172.32.0.1"]) expect(lan(url)).toThrow(/APP_URL/);
  });

  test("production requires APP_URL (https, or http on localhost)", () => {
    expect(problemsOf({ NODE_ENV: "production", DATABASE_URL: DB }).map((p) => p.name)).toEqual(["APP_URL"]);
    expect(problemsOf({ ...prod, APP_URL: "http://book.example.com" }).map((p) => p.name)).toEqual(["APP_URL"]);
    expect(problemsOf({ ...prod, APP_URL: "not a url" }).map((p) => p.name)).toEqual(["APP_URL"]);
    expect(getEnv(prod).APP_URL).toBe("https://book.example.com");
    expect(getEnv({ ...prod, APP_URL: "http://localhost:3000" }).APP_URL).toBe("http://localhost:3000");
  });

  test("the production APP_URL rule is skipped while next build runs (no runtime variables in the image build)", () => {
    const saved = process.env.NEXT_PHASE;
    process.env.NEXT_PHASE = "phase-production-build";
    try {
      expect(getEnv({ NODE_ENV: "production", DATABASE_URL: DB }).NODE_ENV).toBe("production");
    } finally {
      if (saved === undefined) delete process.env.NEXT_PHASE;
      else process.env.NEXT_PHASE = saved;
    }
  });

  test("WhatsApp send credentials come as a pair; secrets need 16+ characters", () => {
    expect(problemsOf({ DATABASE_URL: DB, WHATSAPP_ACCESS_TOKEN: "tok" }).map((p) => p.name)).toEqual(["WHATSAPP_PHONE_NUMBER_ID"]);
    expect(problemsOf({ DATABASE_URL: DB, WHATSAPP_PHONE_NUMBER_ID: "123" }).map((p) => p.name)).toEqual(["WHATSAPP_ACCESS_TOKEN"]);
    expect(problemsOf({ DATABASE_URL: DB, WHATSAPP_ACCESS_TOKEN: "tok", WHATSAPP_PHONE_NUMBER_ID: "12ab" }).map((p) => p.name)).toEqual(["WHATSAPP_PHONE_NUMBER_ID"]);
    expect(getEnv({ DATABASE_URL: DB, WHATSAPP_ACCESS_TOKEN: "tok", WHATSAPP_PHONE_NUMBER_ID: "123", WHATSAPP_APP_SECRET: SECRET }).WHATSAPP_APP_SECRET).toBe(SECRET);
    expect(problemsOf({ DATABASE_URL: DB, WHATSAPP_APP_SECRET: "tooshort" }).map((p) => p.name)).toEqual(["WHATSAPP_APP_SECRET"]);
  });

  test("WhatsApp template names are optional, validated, and need APP_URL for the link variable", () => {
    const env = getEnv({ DATABASE_URL: DB });
    expect([env.WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED, env.WHATSAPP_LANGUAGE_EN, env.WHATSAPP_LANGUAGE_ZH]).toEqual([undefined, "en", "zh_CN"]);
    expect(getEnv({ DATABASE_URL: DB, WHATSAPP_TEMPLATE_RESERVATION_CANCELLED: "tably_cancelled" }).WHATSAPP_TEMPLATE_RESERVATION_CANCELLED).toBe("tably_cancelled");
    expect(problemsOf({ DATABASE_URL: DB, WHATSAPP_TEMPLATE_RESERVATION_CANCELLED: "Bad Name!", WHATSAPP_LANGUAGE_ZH: "chinese" }).map((p) => p.name)).toEqual([
      "WHATSAPP_TEMPLATE_RESERVATION_CANCELLED",
      "WHATSAPP_LANGUAGE_ZH",
    ]);
    expect(problemsOf({ DATABASE_URL: DB, WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED: "tably_confirmed" }).map((p) => p.name)).toEqual(["APP_URL"]);
    expect(getEnv({ DATABASE_URL: DB, APP_URL: "https://x.example.com", WHATSAPP_TEMPLATE_RESERVATION_RESCHEDULED: "tably_rescheduled", WHATSAPP_LANGUAGE_ZH: "zh_HK" }).WHATSAPP_LANGUAGE_ZH).toBe("zh_HK");
  });
});
