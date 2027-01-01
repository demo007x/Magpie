import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import App from "./App";
import PopCard from "./pops";
import ShelfView from "./ShelfView";
import { interceptExternalLinks } from "../shared/external-links";
import { initLocale, t } from "../shared/i18n";
import "./floating.css";
// KaTeX 公式排版样式与字体（字体经 Vite 打进产物，离线可用、零外联）
import "katex/dist/katex.min.css";

// dev 专用自愈：结果窗/胶囊窗常驻后台，隐藏时 WebView2 被系统节流，vite 的
// HMR websocket 会断连——之后所有样式/代码更新都收不到，窗口再显示就一直跑
// 旧代码（本次会话「改了没生效」的根因）。断连后窗口重新可见即整页重载；
// 生产构建 import.meta.hot 不存在，此分支整体剔除
if (import.meta.hot) {
  let hmrDead = false;
  import.meta.hot.on("vite:ws:disconnect", () => {
    hmrDead = true;
  });
  document.addEventListener("visibilitychange", () => {
    if (hmrDead && document.visibilityState === "visible") location.reload();
  });
}

// 应用内链接一律外部打开（结果窗译文里的 URL 等），webview 永不自行导航
interceptExternalLinks();

// 界面语言：拉取设置算生效语言并挂 locale://changed（不阻塞首帧，拉到后整体刷新）
void initLocale();

// 平台根类：Windows 上窗口阴影（DWM 矩形投影）在透明窗上不渲染，
// 悬浮感由 CSS 自绘接管（floating.css 的 html.win 规则，对齐 toast.css 先例）；
// macOS 保持 NSWindow 原生阴影（按内容 alpha 形状画影），不加根类、样式零改动
if (!/Mac/i.test(navigator.platform)) {
  document.documentElement.classList.add("win");
  // 物理像素对齐变量：发丝描边/圆角按物理像素取值（floating.css html.win），
  // 跨屏拖动触发 DPI 变化时随 resize 刷新
  const syncDpr = () =>
    document.documentElement.style.setProperty("--dpr", String(window.devicePixelRatio || 1));
  syncDpr();
  window.addEventListener("resize", syncDpr);
}

// 窗口身份：floating = 划词胶囊；floating-panel / floating-menu = Windows 分离卡
// 的二级浮层窗口（方案甲「一卡一窗」，哑渲染端，见 pops.tsx）；ocr / pin-* 走 App
const WIN_LABEL = (() => {
  try {
    return getCurrentWebviewWindow().label;
  } catch {
    return "floating";
  }
})();
const IS_POP = WIN_LABEL === "floating-panel" || WIN_LABEL === "floating-menu";
// 暂存架窗口（内容中转面板）：自包含渲染端，见 ShelfView.tsx
const IS_SHELF = WIN_LABEL === "shelf";
// 窗口标签挂根类：CSS 按窗口作用域写规则（如深色材质只给条窗挂 vibrancy 透亮层，
// 结果窗保持不透明阅读面），不误伤其他窗口
document.documentElement.classList.add(`w-${WIN_LABEL}`);

// 主题根类：App 与弹层窗口（floating-panel/menu）共用同一外观设置——弹层窗口
// 若不挂主题类会跟系统偏好走（系统浅色 + 应用深色 → 深色胶囊条旁出白卡片错配）；
// appearance = auto 时不挂类，交由 prefers-color-scheme 媒体查询
const applyTheme = (t: string) => {
  document.documentElement.classList.toggle("theme-light", t === "light");
  document.documentElement.classList.toggle("theme-dark", t === "dark");
};
invoke<{ appearance?: string }>("get_settings")
  .then((s) => applyTheme(s.appearance ?? "auto"))
  .catch(() => undefined);
getCurrentWebviewWindow()
  .listen<string>("theme://appearance", (e) => applyTheme(e.payload))
  .catch(() => undefined);

// 悬浮窗是透明无边框窗口：渲染树一旦崩溃，窗口就变成全透明空壳，
// 用户看到的不是报错而是"胶囊没出现"。边界把异常显示出来并写进日志，
// 便于在终端（ui_debug_log）直接定位崩溃原因。
class FloatingBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    invoke("ui_debug_log", {
      msg: `FLOATING CRASH: ${error.message}\n${info.componentStack ?? ""}`,
    }).catch(() => undefined);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 12,
            borderRadius: 12,
            color: "#fff",
            background: "#b3261e",
            fontSize: 12,
            whiteSpace: "pre-wrap",
            maxWidth: 360,
          }}
        >
          {t("floating.uiError", { msg: String(this.state.error.message ?? this.state.error) })}
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <FloatingBoundary>{IS_POP ? <PopCard /> : IS_SHELF ? <ShelfView /> : <App />}</FloatingBoundary>
  </React.StrictMode>,
);
