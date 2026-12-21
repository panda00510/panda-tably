import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

// 只用 Node 自带的 scrypt，不引第三方哈希库。参数按 OWASP 建议（N=2^17, r=8, p=1）。
// 存储格式自带参数：scrypt$<log2N>$<r>$<p>$<salt>$<hash>，以后调高参数时旧密码仍能校验。
const LOG_N = 17;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;

function derive(password: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  const N = 2 ** logN;
  const options: ScryptOptions = { N, r, p, maxmem: 256 * N * r };
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, KEY_LENGTH, options, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, LOG_N, R, P);
  return ["scrypt", LOG_N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, logN, r, p, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !logN || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await derive(password, Buffer.from(salt, "base64"), Number(logN), Number(r), Number(p));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// 邮箱不存在时也跑一次完整哈希，让「账号不存在」和「密码错误」的响应时间一样，防止探测账号。
let dummyHash: Promise<string> | undefined;
export async function burnPasswordCheck(password: string) {
  dummyHash ??= hashPassword("panda-tably-timing-equalizer");
  await verifyPassword(password, await dummyHash);
}
