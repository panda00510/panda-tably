// 暗色主题的判断规则只在这里写一份：首屏内联脚本、根布局的补挂和主题按钮共用。

export const THEME_STORAGE_KEY = "panda-tably-theme";

/**
 * 按保存的设置给 <html> 加 / 去 dark 类；没存过就看系统偏好。
 * 这个函数会被原样转成字符串塞进内联脚本，所以函数体里只能用参数和浏览器全局，不能引用模块里的其他东西。
 */
export function applySavedTheme(key: string) {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(key);
  } catch {
    // 隐私模式读不了：按系统偏好
  }
  const dark = saved === "dark" || (saved !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}

/** 在首屏渲染前同步执行，避免暗色模式刷新时白屏闪烁。 */
export const THEME_INIT_SCRIPT = `(${applySavedTheme})(${JSON.stringify(THEME_STORAGE_KEY)})`;
