import { createNavigation } from "next-intl/navigation";
import { routing } from "./routing";

// 站内跳转一律用这里的 Link / useRouter，切语种时会同步写 cookie。
export const { Link, redirect, usePathname, useRouter, getPathname } = createNavigation(routing);
