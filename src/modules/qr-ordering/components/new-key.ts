/** 幂等键 / clientKey：crypto.getRandomValues 在局域网 http 调试页也能用（randomUUID 不行）。 */
export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
