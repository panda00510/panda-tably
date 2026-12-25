import { describe, expect, test } from "vitest";
import { getEnv } from "./env";
import { backupFileName, diffCounts, listBackups, pgBinary, pgDumpArgs, pgRestoreArgs, pgTarget, selectPrunable, tempDbName, withDatabase } from "./backup";

const at = new Date("2026-12-21T10:30:15.123Z");

describe("backupFileName / listBackups / selectPrunable", () => {
  test("name is UTC, second precision, sorts by time", () => {
    expect(backupFileName("panda_tably", at)).toBe("panda_tably_20261221T103015Z.dump");
    expect(backupFileName("panda_tably", at) < backupFileName("panda_tably", new Date("2026-12-21T10:30:16Z"))).toBe(true);
  });

  const files = [
    "panda_tably_20261218T020000Z.dump",
    "panda_tably_20261220T020000Z.dump",
    "panda_tably_20261219T020000Z.dump",
    "panda_tably_20261221T020000Z.dump.partial", // 半成品不算
    "panda_tably_test_20261201T020000Z.dump", // 别的库不算（前缀相同也不算）
    "notes.txt",
    "panda_tably_20261221T020000Z.dump",
  ];

  test("only this database's finished dumps count, newest first", () => {
    expect(listBackups(files, "panda_tably")).toEqual([
      "panda_tably_20261221T020000Z.dump",
      "panda_tably_20261220T020000Z.dump",
      "panda_tably_20261219T020000Z.dump",
      "panda_tably_20261218T020000Z.dump",
    ]);
  });

  test("prunes everything beyond the newest N and never touches foreign files", () => {
    expect(selectPrunable(files, "panda_tably", 2)).toEqual(["panda_tably_20261219T020000Z.dump", "panda_tably_20261218T020000Z.dump"]);
    expect(selectPrunable(files, "panda_tably", 10)).toEqual([]);
  });

  test("a bad retention count throws instead of deleting everything", () => {
    for (const keep of [0, -1, 1.5, Number.NaN]) expect(() => selectPrunable(files, "panda_tably", keep)).toThrow();
  });

  test("db names with regex characters are matched literally", () => {
    expect(listBackups(["a.b_20261221T020000Z.dump", "axb_20261221T020000Z.dump"], "a.b")).toEqual(["a.b_20261221T020000Z.dump"]);
  });
});

describe("pgTarget / withDatabase", () => {
  const url = "postgres://pa%40nda:p%2Fw%3Ad@db.example.com:6543/panda_tably?sslmode=require";

  test("splits the URL into PG* variables (decoded) and keeps the password out of argv", () => {
    const { env, dbName } = pgTarget(url);
    expect(dbName).toBe("panda_tably");
    expect(env).toEqual({ PGHOST: "db.example.com", PGPORT: "6543", PGUSER: "pa@nda", PGPASSWORD: "p/w:d", PGDATABASE: "panda_tably", PGSSLMODE: "require" });
    const argv = [...pgDumpArgs("/x/y.dump"), ...pgRestoreArgs("t", "/x/y.dump")].join(" ");
    expect(argv).not.toContain("p/w:d");
    expect(argv).not.toContain("db.example.com");
  });

  test("minimal URL, database override, missing database", () => {
    expect(pgTarget("postgres://u@localhost/app").env).toEqual({ PGHOST: "localhost", PGUSER: "u", PGDATABASE: "app" });
    expect(pgTarget(url, "tmp").env.PGDATABASE).toBe("tmp");
    expect(() => pgTarget("postgres://u@localhost")).toThrow();
  });

  test("withDatabase swaps only the database name", () => {
    expect(withDatabase("postgres://u:p@h:5433/a?sslmode=disable", "b")).toBe("postgres://u:p@h:5433/b?sslmode=disable");
  });
});

describe("arguments and binaries", () => {
  test("pg_dump uses custom format, no owner/ACL, writes to the given file", () => {
    expect(pgDumpArgs("out.dump")).toEqual(["-Fc", "--no-owner", "--no-acl", "-f", "out.dump"]);
  });

  test("pg_restore stops at the first error and names the target database", () => {
    expect(pgRestoreArgs("tmp", "in.dump")).toEqual(["--no-owner", "--no-acl", "--exit-on-error", "-d", "tmp", "in.dump"]);
  });

  test("PG_BIN_DIR is honoured; .exe on Windows only", () => {
    expect(pgBinary("pg_dump", undefined, "linux")).toBe("pg_dump");
    expect(pgBinary("pg_dump", "/opt/pg/bin", "linux")).toBe("/opt/pg/bin/pg_dump");
    expect(pgBinary("pg_restore", undefined, "win32")).toBe("pg_restore.exe");
  });

  test("temp database names carry the fixed prefix", () => {
    expect(tempDbName(at)).toBe("restorecheck_20261221103015");
  });
});

describe("diffCounts", () => {
  const m = (o: Record<string, number>) => new Map(Object.entries(o));

  test("strict: equal passes, any difference or missing table fails", () => {
    expect(diffCounts(m({ a: 1, b: 2 }), m({ a: 1, b: 2 }))).toEqual([]);
    expect(diffCounts(m({ a: 1, b: 2 }), m({ a: 1, b: 1 }))).toEqual([{ table: "b", source: 2, restored: 1 }]);
    expect(diffCounts(m({ a: 1 }), m({ a: 1, extra: 0 }))).toEqual([{ table: "extra", source: null, restored: 0 }]);
    expect(diffCounts(m({ a: 1, b: 0 }), m({ a: 1 }))).toEqual([{ table: "b", source: 0, restored: null }]);
  });

  // 备份之后源库照常增删（购物车下单即删、会话过期即删），业务行数两个方向都可能对不上。
  test("lenient: only missing tables and the migration records are checked", () => {
    expect(diffCounts(m({ a: 5, cart_lines: 0 }), m({ a: 3, cart_lines: 2 }), true)).toEqual([]);
    expect(diffCounts(m({ a: 1, b: 0 }), m({ a: 1 }), true)).toEqual([{ table: "b", source: 0, restored: null }]);
    const migrations = "drizzle.__drizzle_migrations";
    expect(diffCounts(m({ [migrations]: 3 }), m({ [migrations]: 2 }), true)).toEqual([{ table: migrations, source: 3, restored: 2 }]);
  });
});

describe("backup settings in getEnv", () => {
  const DB = "postgres://u:p@localhost:5432/app";

  test("defaults to keeping 14, no directories set", () => {
    const env = getEnv({ DATABASE_URL: DB });
    expect(env.BACKUP_KEEP).toBe(14);
    expect(env.BACKUP_DIR).toBeUndefined();
    expect(env.PG_BIN_DIR).toBeUndefined();
  });

  test("accepts overrides, blank counts as unset, rejects a bad count", () => {
    const env = getEnv({ DATABASE_URL: DB, BACKUP_KEEP: "30", BACKUP_DIR: "D:\\backups", PG_BIN_DIR: "" });
    expect(env).toMatchObject({ BACKUP_KEEP: 30, BACKUP_DIR: "D:\\backups" });
    expect(env.PG_BIN_DIR).toBeUndefined();
    expect(() => getEnv({ DATABASE_URL: DB, BACKUP_KEEP: "0" })).toThrow(/BACKUP_KEEP/);
  });
});
