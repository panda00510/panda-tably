"use client";

import { useCallback, useEffect, useRef } from "react";

/** history.state 上的记号：这一条是「打开了一层」时加的。 */
const MARK = "ptLayer";
const marked = () => window.history.state?.[MARK] === true;

/**
 * 盖在页面上的一层（底部弹层、侧边面板、订座第 2 步）：打开时占一条历史记录，手机的返回键 / 返回手势关掉它，
 * 而不是离开页面；用别的办法关掉时把那条记录退掉，不留「按了没反应」的返回。
 * 同一页同一时刻只用一个：几个弹层合起来传一个 open，换一个弹层仍是同一条记录。
 *
 * - 记没记过以 pushed 为准：router.refresh / server action 会重写 history.state，记号可能没了。
 * - 记号只用来认出「刷新页面、按前进」之后残留的那一条，认出来就退掉。
 * - Next 改过 pushState：会把它自己的路由状态抄到新记录上，退回来时页面原样恢复。
 */
export function useBackClose(open: boolean, close: () => void) {
  const state = useRef({ open, close, pushed: false, popping: false });
  useEffect(() => {
    state.current.close = close;
  });

  /** 让历史记录和 open 对上。history.back() 是异步的：它回来之前什么都不做，回来后再对一次。 */
  const sync = useCallback(() => {
    const s = state.current;
    if (s.popping) return;
    if (s.open && !s.pushed) {
      s.pushed = true;
      window.history.pushState({ [MARK]: true }, "");
    } else if (!s.open && s.pushed) {
      s.pushed = false;
      s.popping = true;
      window.history.back();
    }
  }, []);

  useEffect(() => {
    const s = state.current;
    // popping 时记号还在当前这条上（开发模式会把 effect 跑两遍），别再认一次、多退一步。
    if (!s.popping) s.pushed = marked();
    const onPop = () => {
      if (s.popping) {
        s.popping = false; // 我们自己退的
      } else if (s.pushed) {
        s.pushed = false; // 用户按了返回
        if (s.open) {
          s.open = false;
          s.close();
        }
      } else {
        s.pushed = marked(); // 前进到了残留的那一条：下面的 sync 会退掉
      }
      sync();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [sync]);

  useEffect(() => {
    state.current.open = open;
    sync();
  }, [open, sync]);
}
