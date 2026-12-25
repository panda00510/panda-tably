import { postJson } from "@/lib/post-json";
import type { BillActions, BillLoadResult, BillPayResult } from "@/modules/billing";
import type { FloorActionResult, FloorActions } from "@/modules/branch-tables";
import { retrying } from "@/modules/qr-ordering/components";

/**
 * 看板和结账面板的操作在浏览器这一头：POST <floorUrl>/<op>。8 秒没回应就中断；超时、断网原样重发
 * （服务端认得出是同一次操作，不会开两次台、收两次款）；401 / 403 不重试，抛给界面提示重新登录。
 */
export function floorApi(floorUrl: string): { actions: FloorActions; billActions: BillActions } {
  const post = <T = FloorActionResult>(op: string, body: object) => retrying(() => postJson<T>(`${floorUrl}/${op}`, body));
  const close: FloorActions["close"] = (sessionId, force = false, confirmUnserved = false) => post("close", { sessionId, force, confirmUnserved });
  return {
    actions: {
      open: (tableId, input, requestKey) => post("open", { tableId, ...input, requestKey }),
      seat: (reservationId) => post("seat", { reservationId }),
      move: (sessionId, toTableId, fromTableId) => post("move", { sessionId, toTableId, fromTableId }),
      close,
      extend: (sessionId, expectedEndAt) => post("extend", { sessionId, expectedEndAt }),
      clear: (sessionId) => post("clear", { sessionId }),
      resolve: (requestId) => post("resolve", { requestId }),
    },
    billActions: {
      load: (sessionId) => post<BillLoadResult>("bill", { sessionId }),
      pay: (sessionId, method, expectedTotalCents, confirmUnserved = false) => post<BillPayResult>("pay", { sessionId, method, expectedTotalCents, confirmUnserved }),
      close,
    },
  };
}
