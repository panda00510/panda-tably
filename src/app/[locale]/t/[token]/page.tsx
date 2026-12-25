import { getLocale } from "next-intl/server";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { BranchTimeZone } from "@/components/branch-time-zone";
import { defaultTimeZone } from "@/i18n/formats";
import { localize } from "@/i18n/localized-text";
import { clientIp } from "@/lib/client-ip";
import { getBranch } from "@/modules/branches";
import { getGuestMenu, getGuestState, getOrderingSessionByToken, guestLimit, isGuestToken } from "@/modules/qr-ordering";
import { GuestOrdering, GuestSkeleton, NotSeated } from "@/modules/qr-ordering/components";
import { addLineAction, changeQuantityAction, serviceAction, setQuantityAction, submitAction } from "./actions";

export default function GuestTablePage({ params }: PageProps<"/[locale]/t/[token]">) {
  return (
    <Suspense fallback={<GuestSkeleton />}>
      <GuestTable params={params} />
    </Suspense>
  );
}

async function GuestTable({ params }: Pick<PageProps<"/[locale]/t/[token]">, "params">) {
  const { token } = await params;
  await connection();
  // 无效格式、未知 token、桌没开台、桌已关台：对外都是同一个「请找服务员」页，不透露哪些码有效。
  if (!isGuestToken(token)) return <NotSeated variant="not_open" />;
  if (!guestLimit("read", token, clientIp(await headers())).ok) return <NotSeated variant="busy" />;
  const found = await getOrderingSessionByToken(token);
  if (!found) return <NotSeated variant="not_open" token={token} />;

  const { session, table } = found;
  const [menu, initial, branch, locale] = await Promise.all([
    getGuestMenu(session.branchId),
    getGuestState(session.id, session.branchId),
    getBranch(session.branchId),
    getLocale(),
  ]);
  return (
    <BranchTimeZone timeZone={branch?.timezone ?? defaultTimeZone}>
      <GuestOrdering
        // 换了会话（关台后重新开台）就整个重建，点单状态不会带到下一桌客人手里。
        key={session.id}
        token={token}
        sessionKey={session.guestKey}
        branchName={branch ? localize(branch.name, locale) : ""}
        tableCode={table.code}
        menu={menu}
        initial={initial}
        actions={{
          add: addLineAction.bind(null, session.guestKey),
          setQuantity: setQuantityAction.bind(null, session.guestKey),
          changeQuantity: changeQuantityAction.bind(null, session.guestKey),
          submit: submitAction.bind(null, session.guestKey),
          service: serviceAction.bind(null, session.guestKey),
        }}
      />
    </BranchTimeZone>
  );
}
