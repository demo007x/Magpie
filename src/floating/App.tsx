// src/floating/App.tsx —— 浮动条工程的组装层：floating（划词胶囊条）/ ocr（结果窗）
// 两个窗口共用本组件，按 IS_OCR 分叉；pin-* 窗口直接渲染 PinView。
//
// 2026-10-27 拆分（纯移动、逻辑零改动）：原 3361 行按域拆为 hook 文件，本文件保留
// 菜单状态机（menu / fading）、phase 状态机、动作执行（runAction——读 13 处 phase、
// 9 处 text 等渲染期值，是状态机的执行臂，刻意不拆）、布局 effect 与全部 JSX。
// 改某个域的行为先去对应文件：
//   env.ts                 窗口身份 / 平台常量 / 轻量共享类型（IS_OCR、POPS_EXTERNAL、HoverMenuId、WindowPos）
//   types.ts               领域类型：Phase 状态机 / PendingView 回包 / ExtractGroups 分组
//   useFloatingSettings.ts 设置状态底座（get_settings 全量 + settings://changed / live 两路刷新；liveRef）
//   useCaptureSession.ts   划词会话生命周期（selection://captured 分诊树 + dismiss 规则）
//   useSynHover.ts         合成 hover + 二级浮层驻留展开/收起 + ghost 态复位（非 key 窗口 hover 全部机制）
//   useCapsuleDrag.ts      胶囊整条拖拽 + 点空白收浮层 + guarded 点击守卫
//   useOcrPanelDrag.ts     结果窗面板拖拽（空白处按住拖、文本区保留选择）
//   usePopsSync.ts         Windows 分离卡：浮层 payload 推送 / 弹层点击回传处理
//   useMaterialSync.ts     macOS vibrancy 材质同步（当前总开关关闭，逻辑保留）
//   PinView.tsx            钉图窗口渲染端（缩放/拖拽/识别/复制）
//   pops.tsx               Windows 弹层窗口的哑渲染端（floating-panel / floating-menu）
// 跨文件共享的 ref（suppressClickRef / dragActiveRef / dwellRef / menuStateRef /
// runIdRef / streamingRef / capturedAtRef…）在本文件 ref 区声明或由 hook 返回，
// 注释标明谁写谁读。hook 调用顺序有约束：useCaptureSession 的监听闭包经 opts
// 捕获 runAction / showExtractPanel，须在二者声明之后调用（见其调用处注释）。
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "../shared/toast";
import {
  COMPANION_CONTENT,
  COMPANION_FIELD_MAP,
  COMPANION_ITEMS,
  COMPANION_WORD,
  isCompanionModel,
  isShortSelection,
} from "../shared/anki";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { renderToStaticMarkup } from "react-dom/server";

// AI 输出里的图片不自动加载：远程图片会在渲染时向第三方服务器发起请求
//（跟踪像素类的外联，与"不收集使用数据"的产品承诺冲突），死链还会显示破图。
// 转为可点链接交给外部浏览器（点击走 external-links 拦截器 → open_url），
// 默认零外联、想看的人自己点。urlTransform 默认值会先剥掉 javascript: 等协议
const mdComponents: Components = {
  img: ({ src, alt }) => (src ? <a href={src}>{alt || src}</a> : null),
};

// markdown 插件组（结果窗与原文预览共用）：gfm 表格 / 数学公式（$...$、
// $$...$$，KaTeX 排版）/ 换行即 <br>。rehype 顺序有讲究：raw 先放行模型输出
// 里的 HTML 标记（<u>下划线、上下标、<br> 等 markdown 表达不了的格式），
// sanitize 白名单消毒随后（默认 GitHub schema：剥 script/事件属性/style，
// markdown 界不用模型给颜色；className 放行——KaTeX 输出与 math 元素依赖
// 类名，剥了公式就散架）。react-markdown 官方口径：rehype-raw 处理不可信
// 输入必须配 rehype-sanitize；CSP（default-src 'self'）是脚本层第二道保险。
// KaTeX 最后跑，吃消毒后幸存的 math 元素。mdToHtml（Anki 卡）刻意不含公式
// 插件：KaTeX 的 HTML 离开本应用的 CSS 就散架，Anki 卡走 MathJax（见 ankiMathHtml）
const mdSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "className"],
  },
};
const mdPlugins = [remarkGfm, remarkMath, remarkBreaks];
const mdRehype = [
  rehypeRaw,
  [rehypeSanitize, mdSchema] as [typeof rehypeSanitize, typeof mdSchema],
  rehypeKatex,
];

/** markdown → HTML 字符串：与结果窗同一渲染管线但**不含公式插件**（KaTeX 的
    HTML 离开本应用的 CSS 就散架）。Anki 桌面端自带 MathJax，公式经 ankiMathHtml
    换成 \(…\) 定界符由 Anki 自己渲染。静态串行渲染（react-dom/server）不挂
    React 树，仅供「要 HTML 字符串」的场景取结果 */
const mdToHtml = (md: string) =>
  renderToStaticMarkup(
    <ReactMarkdown remarkPlugins={mdPlugins} rehypePlugins={mdRehype} components={mdComponents}>
      {md}
    </ReactMarkdown>,
  );

/** Anki 卡片用的 markdown → HTML：公式（$…$ 与 $$…$$）换成 Anki MathJax 的
    定界符占位后再渲染。不能直接写 \(…\) 进 markdown——remark 会把 \( 当转义
    括号吃掉反斜杠；也不能让 mdToHtml 出 KaTeX HTML——卡片里没有 KaTeX CSS。
    占位绕开 markdown 管线后在成品 HTML 里还原，Anki 打开卡片时 MathJax 接手 */
function ankiMathHtml(md: string): string {
  const stash: string[] = [];
  const stashed = md.replace(
    /\$\$([^$]+)\$\$|\$([^\s$](?:[^$\n]*[^\s$])?)\$/g,
    (_, disp: string, inline: string) => {
      const math = (disp ?? inline ?? "").trim();
      stash.push(disp !== undefined ? `\\[${math}\\]` : `\\(${math}\\)`);
      return `%%MGZ${stash.length - 1}%%`;
    },
  );
  const html = mdToHtml(stashed);
  return html.replace(/%%MGZ(\d+)%%/g, (_, i: string) => {
    const math = stash[Number(i)] ?? "";
    // MathJax 读的是 HTML 文本节点：HTML 特殊字符要转义，反斜杠原样保留
    return math
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  });
}

/** 纯文本 → 字段 HTML：只把换行换成 <br>（Anki 字段按 HTML 渲染，多行不转
    会被挤成一行）。逐字材料（正面划词原文、机器翻译结果）走此路，不做
    markdown 解释——与结果窗对这两类内容的纯文本渲染同构 */
const nl2br = (s: string) => s.replaceAll("\n", "<br>");
import {
  AudioLines,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ImagePlus,
  Pin,
  PinOff,
  ScanSearch,
  Volume2,
} from "lucide-react";
import PinView from "./PinView";
import { CheckIcon, CloseIcon, CopyIcon, iconOf } from "./icons";
import {
  detectAndOpenCalendar,
  eventLabel,
  formatDateLabel,
  openEventInCalendar,
  openInCalendar,
  type DateHit,
} from "./calendar";
import {
  SHELF_ACTIONS,
  actionLabel,
  actionPrompt,
  actionRegistry,
  isContextAction,
  isShelfAction,
  shelfCustomDefs,
} from "../shared/actions";
import { engineDisplayName } from "../shared/engineNames";
import { t, useLocale, getLocale } from "../shared/i18n";
import { qrView } from "../shared/qrPayload";
import { aiChat } from "../shared/ai";
import {
  buildExtractPrompt,
  parseAiExtract,
  type AiExtractResult,
} from "../shared/aiExtract";
import { TRANSLATE_SERVICES, translateMissingReason, translateService } from "../shared/translate";
import {
  hasMarkdownTable,
  hasMathExpression,
  normalizeMarkdownTables,
  visionMightSayNoText,
  visionOcrPrompt,
  visionOcrUserText,
  visionSaysNoText,
  visionSplit,
  visionUserText,
} from "../shared/aiVision";
import type { OcrLocalResult } from "./types";
import {
  extractAll,
  extractCode,
  extractEmail,
  extractPath,
  extractTel,
  extractUrl,
} from "../shared/textContext";
import type { DictEntry, PathOutcome, SearchEngine, Settings } from "../shared/types";
import { formatDictEntry } from "../shared/dict";

// 窗口身份与平台常量拆至 ./env.ts（App.tsx 拆分导航见本文件头部注释）
import { IS_OCR, IS_PIN, IS_WINDOWS, POPS_EXTERNAL } from "./env";
import type { HoverMenuId, ScreenRect, WindowPos } from "./env";
import type { PendingView, Phase } from "./types";
import { EXTRACT_GROUPS, type ExtractGroups } from "./types";
import { useMaterialSync } from "./useMaterialSync";
import { useOcrPanelDrag } from "./useOcrPanelDrag";
import { useCapsuleDrag } from "./useCapsuleDrag";
import { usePopsSync } from "./usePopsSync";
import { useSynHover } from "./useSynHover";
import { useFloatingSettings } from "./useFloatingSettings";
import { useCaptureSession } from "./useCaptureSession";

// ExtractGroups / EXTRACT_GROUPS 拆至 ./types.ts

/** 数量最多的实体类型（面板图标用） */
function dominantGroup(groups: ExtractGroups): string {
  let best: keyof ExtractGroups = "link";
  for (const g of EXTRACT_GROUPS) {
    if (groups[g.id].length > groups[best].length) best = g.id;
  }
  return best;
}

/** Rust open_local_path 的六档回包 → 提示文案键。键型用 PathOutcome 而不是 string：
 *  Rust 侧新增一档时这里编译期就报错，不会把 unknown 当成功提示发出去 */
const PATH_OUTCOME_KEYS: Record<PathOutcome, string> = {
  "opened-dir": "path.openedDir",
  "opened-reveal": "path.openedReveal",
  "opened-app": "path.openedApp",
  missing: "path.missing",
  failed: "path.failed",
  unsupported: "path.unsupported",
};

/** URL 展示：域名正文字色、路径弱化灰，并列多条时一眼分辨站点。
 * 超长 URL（如贴图床/markdown 图片链接）中段省略：保目录头 + 尾段（文件名），
 * hash 类文件名的差异在开头，故尾段超长时掐中段保留开头；
 * 原始完整值始终用于复制（提取值不改动），悬停 tooltip 看全文。
 * 切分交给 URL 标准解析器，解析失败退回纯文本 */
function renderUrl(item: string): React.ReactNode {
  let u: URL;
  try {
    u = new URL(item);
  } catch {
    return item;
  }
  const path = item.slice(u.origin.length);
  if (!path) return item;
  if (item.length <= 46) {
    return (
      <>
        {u.origin}
        <span className="url-path">{path}</span>
      </>
    );
  }
  const cut = path.lastIndexOf("/");
  const dir = cut <= 0 ? "" : path.slice(0, cut);
  const file = cut <= 0 ? path : path.slice(cut);
  const dirShow = dir.length > 16 ? dir.slice(0, 16) : dir;
  const fileShow = file.length > 26 ? file.slice(0, 12) + "…" + file.slice(-9) : file;
  return (
    <>
      {u.origin}
      <span className="url-path">
        {dirShow}…{fileShow}
      </span>
    </>
  );
}

// 图标表/工具钮图标已拆至 ./icons（pops.tsx 与 App 共用）

// Phase 状态机类型拆至 ./types.ts（ExtractGroups / EXTRACT_GROUPS / PendingView 同）

// 重复查询缓存：同动作 + 同服务 + 同文本，5 分钟内直接复用结果
// （容量 50，LRU 淘汰；划词场景「反复选中同一段」很常见）
const resultCache = new Map<string, { output: string; at: number }>();
const CACHE_TTL = 5 * 60_000;
const CACHE_CAP = 50;

// 分离卡几何常量（与 floating/mod.rs 的 FLOAT_PAD / floating.css html.win 的
// margin 一致）：FLOAT_PAD = 卡片四周透明留白，双平台统一 8px。macOS：原生
// NSWindow shadow 按内容 alpha 轮廓画影，需要透明出血作渲染空间；Windows：
// 出血区画 CSS 轻投影承担悬浮感（2026-10-26 恢复出血——零出血时胶囊在
// Windows 没有任何深度信号；历史「透明圈」根因是 toast 的影太淡而非出血
// 本身，见 floating.css html.win 块注释与 docs/03 §B.1.1）。
// CARD_GAP = 胶囊与二级卡片的缝。
const FLOAT_PAD = 8;
const CARD_GAP = 3;

// HOVER_OPEN_MS / HOVER_CLOSE_MS / MENU_FADE_MS 拆至 ./useSynHover.ts

// hover 驻留的作用域入口 id（menu 状态取值域的子集）：
// chev:* = 胶囊动作 ⌄，overflow = 最右收纳钮，pmenu:* = 收纳面板行的行侧菜单
// （面板开着才可达，故行 hover 恒走「已开即切」，不走驻留分支），
// search/translate/obsidian = 结果窗口动作行 ⌄（同窗流内菜单，窗口向下生长）。
// 类型定义拆至 ./env.ts（hook 文件共用）
type MenuState = HoverMenuId;

function cacheGet(key: string): string | null {
  const hit = resultCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL) {
    resultCache.delete(key);
    return null;
  }
  resultCache.delete(key);
  resultCache.set(key, hit); // LRU touch
  return hit.output;
}

function cachePut(key: string, output: string) {
  if (resultCache.size >= CACHE_CAP) {
    const oldest = resultCache.keys().next().value;
    if (oldest !== undefined) resultCache.delete(oldest);
  }
  resultCache.set(key, { output, at: Date.now() });
}

// 结果窗口待显示结果（Rust ocr_take_pending 的返回结构）
// ---- 钉图视图：无边框置顶窗口内渲染截图 ----
// 交互：图片即拖拽区（data-tauri-drag-region 系统级拖动）；滚轮缩放；
// 悬停工具条（识别文字 / 复制图片 / 关闭）；Esc 关闭。
// 识别原文（可编辑）：OCR 可能识别错字，错字会静默传导给后续动作——
// 允许在原地用 contentEditable 纯文本修正，onInput 同步回 phase.text。
// DOM 回写仅在文本「外部变化」（新识别/重置）时发生：用户输入引发的重渲染里
// DOM 与 state 已一致，跳过回写以保住光标位置（受控 contentEditable 的经典坑）
function EditableSource({
  text,
  sourceRef,
  onEdit,
}: {
  text: string;
  sourceRef: React.RefObject<HTMLDivElement | null>;
  onEdit: (t: string) => void;
}) {
  useLayoutEffect(() => {
    const el = sourceRef.current;
    if (el && el.textContent !== text) el.textContent = text;
  }, [text, sourceRef]);
  return (
    <div
      ref={sourceRef as React.RefObject<HTMLDivElement>}
      className="ocr-source"
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      onInput={(e) => onEdit(e.currentTarget.textContent ?? "")}
    />
  );
}

// 翻译的富结果：译文主体 + 要点（学习辅助）。展示分层，复制只取译文。
function splitTranslate(output: string): { main: string; notes: string | null } {
  let s = output.trim();
  if (s.startsWith("【译文】")) s = s.slice(4).trim();
  // 模型偶尔会给译文加 markdown 引用前缀（>），提示词已禁止；此处兜底剥掉，
  // 避免被渲染成引用块样式（翻译应为纯文本，不添加程序自带的装饰）
  while (s.startsWith(">")) s = s.replace(/^>\s?/m, "").trim();
  const i = s.indexOf("【要点】");
  if (i < 0) return { main: s, notes: null };
  return { main: s.slice(0, i).replace(/^>\s?/gm, "").trim(), notes: s.slice(i + 4).trim() || null };
}

// 朗读用的纯文本：结果区按 markdown 渲染，直接念原文会把 ** # - 念成符号。
// 只做最小清理（标记符、标题/列表前缀、链接保留文字、代码整段跳过）
function plainForSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    // 公式整段剥掉：LaTeX 命令念出来是天书（$ 也常是价格符号，别让朗读含进去）
    .replace(/\$\$[^$\n]*\$\$/g, " ")
    .replace(/\$[^\s$](?:[^$\n]*[^\s$])?\$/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}[-*+]\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    // 表格：分隔线整行删掉，其余行的单元格竖线换成停顿空格——不处理的话
    // 朗读会把竖线和横线当内容念出来。竖线两侧只吃行内空白：吃换行的话
    // 上一行行尾与下一行行首的两个竖线连同换行会被并成一个空格；
    // 行首行尾的竖线直接删掉，不留悬空空格
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/gm, "")
    .replace(/^[ \t]*\|[ \t]*|[ \t]*\|[ \t]*$/gm, "")
    .replace(/[ \t]*\|[ \t]*/g, " ")
    .replace(/(\*\*|__|~~|\*)/g, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

export default function App() {
  // 界面语言：订阅 locale store（语言切换整体重渲染，渲染期 t() 取词）
  useLocale();
  // 钉图窗口：只渲染图片视图（不注册划词监听、不渲染浮动条/面板）
  if (IS_PIN) return <PinView />;

  const [text, setText] = useState("");
  // 胶囊锚点：普通划词 = 光标锚点 (x,y)；截图胶囊 = 选区右下角 + 框选矩形
  // rect（Rust show_floating_bar 据此走 place_rect 右下角锚定）
  const [pending, setPending] = useState<{
    x: number;
    y: number;
    rect?: [number, number, number, number];
  } | null>(null);
  // 截图胶囊会话挂起标记（snip://captured 置位，事件闭包经 opts 读取最新值）
  const snipRef = useRef(false);
  // OCR 面板钉住：钉住后忽略 dismiss（ref 供事件闭包读最新值）
  const [ocrPinned, setOcrPinned] = useState(false);
  const ocrPinnedRef = useRef(false);
  // ⏱ 划词弹出耗时测量：captured 事件到达时刻，show_floating_bar 返回时结算
  const capturedAtRef = useRef(0);
  const setOcrPinnedState = (v: boolean) => {
    ocrPinnedRef.current = v;
    setOcrPinned(v);
  };
  // ---- 设置状态底座：拆至 ./useFloatingSettings.ts（get_settings 全量 +
  // settings://changed 重拉 + settings://live 增量；liveRef 供 runAction 首帧闭包读）----
  const {
    actions,
    actionOrder,
    customActions,
    shelfCustomActions,
    liveRef,
    capsuleMax,
    vision,
    translateEnabled,
    translateDefault,
    translateOrder,
    translateCfg,
    providers,
    defaultProviderId,
    engines,
    defaultSearch,
    obsidianCfg,
    ankiCfg,
    dictReady,
  } = useFloatingSettings();
  const [flashId, setFlashId] = useState<string | null>(null);
  const [flashMsg, setFlashMsg] = useState("");
  // 展开的二级浮层（同屏只开一个入口）："search"/"translate"/"obsidian" 仅供 OCR
  // 结果窗口的动作行 chips 沿用（obsidian = 存入目标：笔记/任务/卡片）；浮动条用
  // overflow（收纳面板）/ chev:*（胶囊动作换渠道/存入目标）/
  // pmenu:*（收纳面板项换渠道/存入目标），二级一律窄单列浮出菜单（形式全局统一）
  const [menu, setMenu] = useState<MenuState | null>(null);
  // 二级菜单当前选中的服务：初始跟随默认服务，点谁谁选中；
  // 点主菜单按钮（走默认服务）时置 null 回落到默认高亮
  const [usedTranslate, setUsedTranslate] = useState<string | null>(null);
  const [usedEngine, setUsedEngine] = useState<string | null>(null);
  // 提取列表（多值面板）的复制反馈
  const [copiedAll, setCopiedAll] = useState(false);
  // 提取列表行内复制的反馈（记录条目内容）
  const [copiedItem, setCopiedItem] = useState<string | null>(null);
  // OCR 面板复制的反馈（复制结果 / 复制识别文本）
  const [copiedOcr, setCopiedOcr] = useState(false);
  // 结果窗朗读中（图标态）：tts://end 回来即复位
  const [speaking, setSpeaking] = useState(false);
  // 胶囊「朗读」动作进行中：同款语义，再点即停；tts://end / 不可用即复位
  const [barSpeaking, setBarSpeaking] = useState(false);
  // 朗读可用（功能开启且音色包已装好）：朗读钮只在此时显示，装/卸与开关
  // 经 tts://changed 与 settings://changed 即时同步
  const [ttsReady, setTtsReady] = useState(false);
  // OCR 面板「钉图」成功的反馈（图标短暂变对勾）
  const [pinOk, setPinOk] = useState(false);
  // 结果窗口完成闪烁：流式结束瞬间呼吸点变绿，2s 后消失（比单纯延迟消失语义清晰）
  const [doneFlash, setDoneFlash] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  // 分离卡几何基准：屏幕矩形（贴边翻转判定）、窗口上次落位、bar 在窗口内偏移。
  // 卡片屏幕坐标 = 窗口位置 + 窗口内偏移；winPos 由 show/resize 返回值与
  // 拖拽结束回读（floating_window_pos）维持，见布局 effect 与 onStageMouseUp
  const screenRef = useRef<ScreenRect | null>(null);
  const winPosRef = useRef<WindowPos | null>(null);
  const barInWinRef = useRef({ x: FLOAT_PAD, y: FLOAT_PAD });
  const overflowRef = useRef<HTMLDivElement | null>(null);
  // 结果窗「更多」浮层（§B.5）：胶囊堆挂 .panel 下（CSS 定位）；横向 chips
  // 需按触发胶囊实测坐标级联，面板与 chips 各持一个 ref（见定位 effect）
  const ocrPanelRef = useRef<HTMLDivElement | null>(null);
  const railChipsRef = useRef<HTMLDivElement | null>(null);
  // 全关守卫镜像（见 captured 分支注释）：监听只注册一次，闭包拿不到渲染期
  // 状态——常驻动作存活性与动作开关的最新值经 ref 每次渲染刷新
  const barLiveRef = useRef(true);
  const actionsRef = useRef(actions);
  // AI 提取的运行令牌：新一次提取使旧流的回调失效（防止陈旧结果覆盖新面板）
  const aiExtractRunRef = useRef(0);
  const menuPopRef = useRef<HTMLDivElement | null>(null);
  // 拖拽后的残余 click 抑制（胶囊拖拽 useCapsuleDrag 与面板拖拽 useOcrPanelDrag
  // 共用；拖拽结束时置 true、140ms 后复位，click 捕获段见到即吞）
  const suppressClickRef = useRef(false);
  // 胶囊拖拽进行中（useCapsuleDrag 维护；合成 hover 拖拽中不开浮层）
  const dragActiveRef = useRef(false);
  // ---- OCR 面板拖拽：拆至 ./useOcrPanelDrag.ts（逻辑零改动）----
  const { onOcrPanelDown, ocrDragActiveRef } = useOcrPanelDrag(suppressClickRef);
  // ---- 合成 hover + 二级浮层驻留展开/收起：拆至 ./useSynHover.ts ----
  // 返回的 refs（dwellRef / menuStateRef）与 switchMenu 供分离卡同步、拖拽、
  // 渲染层共用；fading / hoverSuppress 驱动退场快照与 hover 挂起类名
  const {
    hoverSuppress,
    setHoverSuppress,
    synHoverRef,
    dwellRef,
    menuStateRef,
    fading,
    switchMenu,
    hoverLeftAtRef,
    subLeftAtRef,
    resetGhostStates,
  } = useSynHover({
    menu,
    setMenu,
    barRef,
    overflowRef,
    menuPopRef,
    ocrPanelRef,
    dragActiveRef,
    ocrDragActiveRef,
  });

  // 钉图失败的反馈（图标变红 + title 显示具体原因，直到下次重试）
  const [pinErr, setPinErr] = useState<string | null>(null);
  const copiedAllTimerRef = useRef<number | undefined>(undefined);
  const copiedItemTimerRef = useRef<number | undefined>(undefined);
  const copiedOcrTimerRef = useRef<number | undefined>(undefined);
  const pinOkTimerRef = useRef<number | undefined>(undefined);
  const flashTimerRef = useRef<number | undefined>(undefined);
  // OCR 结果区：同一套智能跟随（默认贴底；用户上翻即暂停 + 回到底部圆钮）
  const ocrBodyRef = useRef<HTMLDivElement | null>(null);
  // 面板主体：菜单溢出量 = 槽位底边相对它的超出部分
  // 二级菜单槽位（动作行正下方）：开合状态机按它量菜单高度
  const ocrStickRef = useRef(true);
  const [ocrStick, setOcrStick] = useState(true);

  const onOcrResultScroll = () => {
    const el = ocrBodyRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    ocrStickRef.current = atBottom;
    setOcrStick(atBottom);
  };

  const ocrJumpToBottom = () => {
    const el = ocrBodyRef.current;
    if (!el) return;
    ocrStickRef.current = true;
    setOcrStick(true);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  const enabledEngines = engines.filter((e) => e.enabled);
  const defaultEngine =
    enabledEngines.find((e) => e.name === defaultSearch) ?? enabledEngines[0] ?? null;
  // 浮动条展开顺序 = 设置页拖拽排序（order），缺省 id 按注册表顺序排后
  const enabledTranslates = TRANSLATE_SERVICES.filter((s) => translateEnabled.includes(s.id)).sort(
    (a, b) => {
      const ia = translateOrder.indexOf(a.id);
      const ib = translateOrder.indexOf(b.id);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    },
  );
  const defaultTranslate =
    enabledTranslates.find((s) => s.id === translateDefault) ?? enabledTranslates[0] ?? null;
  // 默认模型服务是否可用（密钥与模型名齐备）：解释/总结等 AI 动作的显示闸——
  // 与动作开关共同决定动作是否出现，用不了的动作不占位（翻译走自有服务列表闸）
  const hasUsableModel = providers.some(
    (p) => p.id === defaultProviderId && p.apiKey.trim() !== "" && p.model.trim() !== "",
  );

  const openEngine = (engine: SearchEngine, q = text.trim()) => {
    const tpl = engine.url.includes("{q}") ? engine.url : `${engine.url}{q}`;
    invoke("open_url", { url: tpl.replace("{q}", encodeURIComponent(q)) })
      .then(() => handoff("search", true, t("floating.opened")))
      .catch(() => handoff("search", false, t("floating.openFailed")));
  };
  const [phase, setPhase] = useState<Phase>({ kind: "bar" });
  // 流式增量渲染后：贴底状态才跟随滚动（用户上翻阅读时不打扰）；新一轮流式结果从贴底开始跟随
  const ocrPrevOutRef = useRef("");
  useLayoutEffect(() => {
    const out = phase.kind === "ocr" ? phase.output : "";
    // 一次性动作（词典/机翻：整段结果与 streaming=false 同帧落地）从内容起始处读起——
    // 「跟随尾巴」是给流式输出准备的，整段结果没有尾巴可跟。判据用「上一帧空 + 本帧非空 +
    // 非流式」，流式首包（streaming=true）与流式收尾（上一帧非空）都不命中，不打扰阅读中的人
    const landedAllAtOnce =
      out !== "" && ocrPrevOutRef.current === "" && phase.kind === "ocr" && !phase.streaming;
    ocrPrevOutRef.current = out;
    const ocrEl = ocrBodyRef.current;
    if (!ocrEl) return;
    if (landedAllAtOnce) {
      ocrStickRef.current = false;
      setOcrStick(false);
      ocrEl.scrollTop = 0;
      return;
    }
    if (ocrStickRef.current) ocrEl.scrollTop = ocrEl.scrollHeight;
  }, [phase]);

  useEffect(() => {
    // 仅在新一轮开始（输出为空）时重置跟随；流式进行中重置会覆盖用户的上翻暂停
    if (phase.kind === "ocr" && phase.output === "") {
      ocrStickRef.current = true;
      setOcrStick(true);
    }
  }, [phase]);

  // 完成闪烁：streaming true→false 且已有输出（出错不闪绿，错误有自己的提示）
  useEffect(() => {
    if (phase.kind !== "ocr" || phase.streaming || !phase.output || phase.error) {
      setDoneFlash(false);
      return;
    }
    setDoneFlash(true);
    const t = window.setTimeout(() => setDoneFlash(false), 2000);
    return () => window.clearTimeout(t);
  }, [phase]);

  const runIdRef = useRef(0);
  const streamingRef = useRef(false);
  // OCR 窗口显示链路状态：新识别结果到来时重置（强制重测量 + 重新显示）
  const lastSizeRef = useRef("");
  const ocrReadyRef = useRef(false);
  // 结果窗动作行溢出收纳（方案 A）：一行放不下时尾部动作收进行尾「更多 ⌃」，
  // 点开在菜单槽位以 chips 呈现（点击即执行）。overflowCount = 收进的数量；
  // tick = 窗口/内容尺寸变化的重新测量信号
  const [ocrOverflow, setOcrOverflow] = useState(0);
  const [, setOcrTick] = useState(0);
  const actionsRowRef = useRef<HTMLDivElement | null>(null);
  // 识别原文 DOM：EditableSource 的 contentEditable 回写（保光标）经此引用
  const sourceRef = useRef<HTMLDivElement | null>(null);
  // 选中发生时来源应用的进程路径（captured 事件带上），供摘录模板 {source} 使用
  const sourceAppRef = useRef("");
  // 选区来源进程 pid（captured 事件携带）：pageurl 反查页面 URL 用，
  // 比 AXFocusedApplication 可靠（点击瞬间系统焦点处于不定状态）
  const sourcePidRef = useRef(0);
  // 原文区自定义总高（px，含 7px 下缝 + 0.5px 边线；null = 走 CSS 两档预设）。
  // 分割条拖动设置，chevron 点预设/双击分割条清除；会话内保持（跨新截图沿用）
  const [sourceH, setSourceH] = useState<number | null>(null);
  // 上次下发的窗口位置目标（去重：尺寸与位置都没变就不重复调 resize）
  const lastPosKeyRef = useRef("");
  // 上次下发的材质签名（去重：窗口没动、卡片也没变就不重复同步材质视图）
  const lastMaterialSigRef = useRef("");

  // 按用户自定义顺序渲染（未配置的按注册表顺序排在后面）。
  // 实体提取与胶囊分流：
  // 无实体 → 不出现；恰好 1 个实体 → 对应动作一键直达；
  // ≥2 个实体（同类型多个或混合类型）→ 单一「提取信息」按钮，点击进分组面板。
  // 动态上下文按钮置顶、不占常驻名额（见 barEntries / ctxEntry 处注释）。
  // 各类动作均可在主界面动作卡片关闭（关闭的类型不提取、不计数）。
  // 日期/地点是异步识别（Rust 命令：NSDataDetector 日期 + NLTagger 地名 NER，µs 级）：
  // text 到达后胶囊先出，命中随即补进分组——晚几十毫秒的渐进出现，换来热路径零负担

  const [dateHits, setDateHits] = useState<DateHit[]>([]);
  const [placeHits, setPlaceHits] = useState<string[]>([]);
  useEffect(() => {
    if (IS_OCR || IS_PIN) return; // OCR 窗口的实体在提取面板 effect 里拉
    if (!text.trim()) {
      setDateHits([]);
      setPlaceHits([]);
      return;
    }
    let cancelled = false;
    Promise.all([
      invoke<DateHit[]>("detect_dates", { text }).catch(() => []),
      invoke<string[]>("detect_places", { text }).catch(() => []),
    ]).then(([dates, places]) => {
      if (cancelled) return;
      setDateHits(dates ?? []);
      setPlaceHits(places ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [text]);

  // OCR 窗口：提取面板的日期/地点组异步补齐（划词导流的多实体面板在此渲染）。
  // AI 提取进行中（aiPending）暂缓——等 AI 定夺后只补 AI 没覆盖到的组；
  // deterministicLoaded 标记保证每组至多回填一次（含回填为空），effect 重入不循环
  useEffect(() => {
    if (!IS_OCR || phase.kind !== "extract" || !phase.text) return;
    if (phase.aiPending || phase.deterministicLoaded) return;
    const needDate = phase.groups.date.length === 0;
    const needAddr = phase.groups.addr.length === 0;
    if (!needDate && !needAddr) return;
    const t = phase.text;
    Promise.all([
      needDate
        ? invoke<DateHit[]>("detect_dates", { text: t }).catch(() => [])
        : Promise.resolve(null),
      needAddr
        ? invoke<string[]>("detect_places", { text: t }).catch(() => [])
        : Promise.resolve(null),
    ]).then(([dates, places]) => {
      setPhase((p) => {
        if (p.kind !== "extract" || p.text !== t || p.deterministicLoaded) return p;
        return {
          ...p,
          deterministicLoaded: true,
          groups: {
            ...p.groups,
            date: dates ? dates.map(formatDateLabel) : p.groups.date,
            addr: places ?? p.groups.addr,
          },
        };
      });
    });
  }, [phase]);

  // 「提取信息」面板入口：正则组（链接/邮箱/电话/验证码）立即出结果；
  // 已配置模型且智能提取开启时，日期/地点等语义信息优先走 AI（区间合并、
  // 裸时间挂靠日期、阶段名作标题），AI 返回的各组经校验后覆盖对应组，
  // AI 失败/零结果则落空，由上面的 effect 用系统识别（NSDataDetector/NLTagger）兜底。
  // 设置现读而非用 ref 镜像：窗口创建即打开面板时 loadSettings 可能尚未回包，
  // 读默认值会误判「未配置 AI」而静默跳过智能路径
  // sourcePid：划词导流的来源进程（pending 携带；截屏 OCR 为 0，无页面 URL 可查）
  // barcodes：二维码载荷（识图来源，Rust 侧 rqrr 解出；划词路径恒空）
  const showExtractPanel = (rawText: string, sourcePid = 0, barcodes: string[] = []) => {
    void (async () => {
      // 来源页面 URL 与设置并行现查（按 pid 直连来源进程 AX，见 pageurl.rs）
      const [s, pageUrl] = await Promise.all([
        invoke<Settings>("get_settings").catch(() => null),
        invoke<string | null>("frontmost_web_url", { pid: sourcePid }).catch(() => null),
      ]);
      const sourceUrl = pageUrl ?? undefined;
      const useAi = Boolean(
        s &&
          s.smartExtract !== false &&
          (s.providers ?? []).some(
            (p) =>
              p.id === s.defaultProviderId && p.apiKey.trim() !== "" && p.model.trim() !== "",
          ),
      );
      const all = extractAll(rawText);
      const groups: ExtractGroups = {
        tel: all.tels,
        email: all.emails,
        link: all.urls,
        qr: barcodes,
        path: IS_WINDOWS ? all.paths : [],
        code: all.codes,
        date: [],
        addr: [],
      };
      setPhase((p) => {
        // 等待设置期间来了新选区/新面板：不覆盖
        if (p.kind === "extract" && p.text && p.text !== rawText) return p;
        return {
          kind: "extract",
          actionId: dominantGroup(groups),
          label: t("floating.extractTitle"),
          groups,
          text: rawText,
          sourceUrl,
          aiPending: useAi || undefined,
        };
      });
      if (!useAi) return;
      const runId = ++aiExtractRunRef.current;
      let buf = "";
      let settled = false;
      const finish = (res: AiExtractResult | null) => {
        if (settled || aiExtractRunRef.current !== runId) return;
        settled = true;
        window.clearTimeout(timer);
        setPhase((p) => {
          if (p.kind !== "extract" || p.text !== rawText) return p;
          const next = { ...p, aiPending: undefined };
          if (!res) return next;
          const g = { ...p.groups };
          if (res.urls.length > 0) g.link = res.urls;
          if (res.emails.length > 0) g.email = res.emails;
          if (res.tels.length > 0) g.tel = res.tels;
          if (res.codes.length > 0) g.code = res.codes;
          if (res.places.length > 0) g.addr = res.places;
          if (res.events.length > 0) {
            next.events = res.events;
            g.date = res.events.map(eventLabel);
          }
          next.groups = g;
          return next;
        });
      };
      const timer = window.setTimeout(() => finish(null), 30_000);
      aiChat(
        [
          { role: "system", content: buildExtractPrompt(s?.actionPrompts) },
          // 来源页面 URL 一并提交：链接往往只在浏览器地址栏而不在选区文本里，
          // AI 可将其计入 urls 组/事件上下文（输出仍须过正则原文校验才采纳）
          {
            role: "user",
            content: sourceUrl
              ? `Source page: ${sourceUrl}\n\n${rawText.slice(0, 4000)}`
              : rawText.slice(0, 4000),
          },
        ],
        null,
        {
          onDelta: (c) => {
            buf += c;
          },
          onDone: () => finish(parseAiExtract(buf, rawText)),
          onError: () => finish(null),
        },
      );
    })();
  };

  const extracted = useMemo(() => {
    const all = extractAll(text);
    // 整段就是一个本机路径 = 位置本身是答案。extractAll 已经在这种输入下清空
    // URL/邮箱/电话/验证码四组，但日期与地点走的是各自独立的识别（不在 extractAll
    // 里），不一起让位的话 E:\2026\1031\x.md 会同时冒出「加入日历」
    const wholePath = IS_WINDOWS && all.paths.length > 0 && actions.path !== false;
    const groups: ExtractGroups = {
      tel: actions.tel !== false ? all.tels : [],
      email: actions.email !== false ? all.emails : [],
      link: actions.link !== false ? all.urls : [],
      // 划词路径没有二维码来源（识图专属），恒空
      qr: [],
      // 盘符是 Windows 的写法：macOS 上选到文档里引用的 E:\a\b 不该给这条动作
      path: wholePath ? all.paths : [],
      code: actions.code !== false ? all.codes : [],
      date: wholePath || actions.date === false ? [] : dateHits.map(formatDateLabel),
      addr: wholePath || actions.addr === false ? [] : placeHits,
    };
    const total =
      groups.tel.length +
      groups.email.length +
      groups.link.length +
      groups.qr.length +
      groups.path.length +
      groups.code.length +
      groups.date.length +
      groups.addr.length;
    return { groups, total };
  }, [text, actions, dateHits, placeHits]);

  // 消费端注册表 = 内置动作 + 已启用的自定义动作。
  // 停用与否在这里一次性筛掉，下游（胶囊条 / 结果窗动作条 / runAction）不再判开关
  const registry = useMemo(
    () => [
      ...actionRegistry(customActions.filter((c) => c.enabled)),
      // 暂存架动作（内置三件 + 暂存架自定义）：只为 byId 解析与导流执行而并入，
      // 胶囊与结果窗动作行按 isShelfAction 排除——它们只从架窗导流执行
      ...SHELF_ACTIONS,
      ...shelfCustomDefs(shelfCustomActions),
    ],
    [customActions, shelfCustomActions],
  );
  const byId = (id: string) => registry.find((a) => a.id === id);

  const searchIdx = actionOrder.indexOf("search");
  const orderKey = (id: string) => {
    const i = actionOrder.indexOf(id);
    return i >= 0 ? i : id === "__ctx" ? searchIdx : 999;
  };

  // 结果窗动作行清单：与胶囊同一套闸（开关 + 配置可用性：服务列表/默认模型/vault）
  // + 同一排序规则（settings.actionOrder 混排序）——行序与设置页/胶囊条一致
  const rowActions = registry
    .filter((a) => {
      // 暂存架批处理动作与「暂存」动作都不进结果窗动作行
      if (isShelfAction(a.id) || a.id === "shelf") return false;
      if (actions[a.id] === false) return false;
      if (a.id === "obsidian") return Boolean(obsidianCfg?.vaultPath);
      if (a.id === "anki") return Boolean(ankiCfg?.deck);
      if (a.id === "dict") return dictReady;
      if (a.id === "translate") return enabledTranslates.length > 0;
      if (a.id === "search") return enabledEngines.length > 0;
      return a.kind === "ai" && hasUsableModel;
    })
    .sort((a, b) => orderKey(a.id) - orderKey(b.id));

  type BarEntry = { id: string; label: string; icon?: string; hasMenu?: boolean; onClick: () => void };

  // 常驻动作列表：上下文动作不在其中——它们由本次选中的内容触发，是动态附加层，
  // 置顶显示、不占「胶囊显示数量」名额、不替换（含隐藏）任何常驻动作
  const barEntries = (() => {
    const entries: BarEntry[] = [];
    for (const a of registry) {
      if (isContextAction(a.id)) continue;
      // 暂存架批处理动作只在架窗底部出现
      if (isShelfAction(a.id)) continue;
      // 「暂存」动作的开关就是划词页动作卡里那一个（actions.shelf），没有第二个总开关
      if (actions[a.id] === false) continue;
      // 动作开关之外的配置闸（与开关共同决定显示，用不了的动作不占位）：
      // 翻译看启用服务列表、搜索看启用引擎列表、其余 AI 动作看默认模型可用性
      if (a.id === "translate" && enabledTranslates.length === 0) continue;
      if (a.id === "search" && enabledEngines.length === 0) continue;
      if (a.id === "speak" && !ttsReady) continue;
      if (a.kind === "ai" && a.id !== "translate" && !hasUsableModel) continue;
      // 「存入 Obsidian」只在已配置 vault 时出现；「Anki」只在已连接 AnkiConnect
      // （连接测试选定牌组）时出现——与结果窗动作行、设置页口径一致
      if (a.id === "obsidian" && !obsidianCfg?.vaultPath) continue;
      if (a.id === "anki" && !ankiCfg?.deck) continue;
      // 「词典」要本机有可读词库（探测在 useFloatingSettings 随设置刷新）
      if (a.id === "dict" && !dictReady) continue;
      entries.push({
        id: a.id,
        label: actionLabel(a),
        icon: a.icon,
        // 存入 Obsidian 的 ⌄ 目标菜单（笔记/任务/卡片）与 Anki 的 ⌄ 类型菜单
        // （单词卡/内容卡）；Anki 仅在配套类型就绪时才有 ⌄
        hasMenu:
          a.id === "obsidian" ||
          (a.id === "anki" &&
            (ankiCfg?.models?.includes(COMPANION_WORD) &&
              ankiCfg?.models?.includes(COMPANION_CONTENT)) === true),
        onClick: () => {
          setMenu(null);
          runAction(a.id);
        },
      });
    }
    entries.sort((a, b) => orderKey(a.id) - orderKey(b.id));
    return entries;
  })();

  // 守卫镜像：每次渲染刷新（captured 监听的闭包由此读取最新值）
  barLiveRef.current = barEntries.length > 0;
  actionsRef.current = actions;

  // 动态上下文按钮：检测到实体才出现，渲染在胶囊最前（对本条选中内容而言，
  // 它比常驻动作更相关）；与常驻动作互不挤占——8 个常驻 + 1 个上下文 = 9 个可见。
  // 截图胶囊会话无文本源，不参与实体提取（text 状态是上一轮划词残留，须挡住）
  const snipMode = phase.kind === "snip";
  const ctxEntry: BarEntry | null = (() => {
    if (snipMode) return null;
    if (extracted.total === 1) {
      const g = extracted.groups;
      const single =
        g.path.length === 1
          ? { id: "path", label: t("action.path") }
          : g.link.length === 1
            ? { id: "link", label: t("action.link") }
            : g.email.length === 1
              ? { id: "email", label: t("action.email") }
              : g.date.length === 1
                ? { id: "date", label: t("action.date") }
                : g.addr.length === 1
                  ? { id: "addr", label: t("action.addr") }
                  : g.tel.length === 1
                    ? { id: "tel", label: t("action.tel") }
                    : { id: "code", label: t("action.code") };
      return {
        id: single.id,
        label: single.label,
        onClick: () => {
          setMenu(null);
          runAction(single.id);
        },
      };
    }
    if (extracted.total > 1) {
      return {
        id: "__extract",
        label: t("floating.extractEntry"),
        onClick: () => {
          setMenu(null);
          // 导流到独立结果窗口（__extract = 结果窗口自行从文本计算分组）
          invoke("push_selection_result", {
            text: text,
            actionId: "__extract",
            service: null,
            pid: sourcePidRef.current,
            sourceApp: sourceAppRef.current,
          }).catch(() => undefined);
          invoke("hide_floating_bar").catch(() => undefined);
          setPhase({ kind: "bar" });
        },
      };
    }
    return null;
  })();

  // 胶囊固定显示前 4 个动作（顺序 = 设置页 actionOrder），其余收进最右 ⌄N；
  // 不足 5 个时无收纳入口，胶囊自然收窄
  const CAPSULE_MAX = Math.max(2, Math.min(8, capsuleMax));
  // 截图胶囊会话（snip://captured）：固定动作组，不走动作注册表——动作语义
  // 是「先识别再执行」（snip_execute，Rust 侧识别后导流），与划词胶囊的
  // 「对文本执行」不同源；可用性口径与常驻动作一致（翻译看启用服务、
  // AI 动作看默认模型）。识别文字恒显示（显式入口：纯码区域没有文本，用户
  // 不会想到去点「识别文字」）；二维码显隐随识图配置（vision.qr，纯本机解码）
  const snipRun = (actionId: string) => {
    setPhase({ kind: "bar" });
    invoke("snip_execute", { actionId }).catch(() => undefined);
    invoke("hide_floating_bar").catch(() => undefined);
  };
  const snipEntries: BarEntry[] = [
    { id: "ocr", label: t("floating.snipOcr"), onClick: () => snipRun("ocr") },
  ];
  if (vision.qr) {
    snipEntries.push({ id: "qr", label: t("floating.snipQr"), onClick: () => snipRun("qr") });
  }
  if (enabledTranslates.length > 0) {
    snipEntries.push({ id: "translate", label: t("action.translate"), onClick: () => snipRun("translate") });
  }
  if (hasUsableModel) {
    snipEntries.push(
      { id: "explain", label: t("action.explain"), onClick: () => snipRun("explain") },
      { id: "summarize", label: t("action.summarize"), onClick: () => snipRun("summarize") },
    );
  }
  const topEntries = snipMode ? snipEntries : barEntries.slice(0, CAPSULE_MAX);
  const restEntries = snipMode ? [] : barEntries.slice(CAPSULE_MAX);

  // OCR 子菜单渲染值：活动菜单优先；纯收起的退场窗口（menu=null）用 fading
  // 续挂旧内容淡出（.m-out + .mflow.still）。切换（menu 已是新值）不续挂
  // 旧内容——新旧同容器叠放会打架，新菜单的入场动画即是切换过渡
  const slotVal: MenuState | null =
    menu === "translate" || menu === "search" || menu === "obsidian" || menu === "anki"
      ? menu
      : menu === null &&
          (fading === "translate" ||
            fading === "search" ||
            fading === "obsidian" ||
            fading === "anki")
        ? fading
        : null;
  const slotGhost = menu === null && slotVal !== null;
  const railLive = menu === "overflow" || !!menu?.startsWith("pmenu:");
  const railGhost =
    !railLive && (fading === "overflow" || !!fading?.startsWith("pmenu:"));
  const pmenuVal =
    menu !== null && menu.startsWith("pmenu:")
      ? menu
      : fading !== null && fading.startsWith("pmenu:")
        ? fading
        : null;
  const pmenuGhost = !(menu !== null && menu.startsWith("pmenu:")) && pmenuVal !== null;

  // ---- vibrancy 材质同步：拆至 ./useMaterialSync.ts（macOS 条窗专属）----
  const { materialActive, materialCards, materialDark, syncMaterial } = useMaterialSync(
    barRef,
    overflowRef,
    menuPopRef,
  );

  useEffect(() => {
    // 主题诊断：appearance=auto 时亮暗由 webview 的 prefers-color-scheme 决定，
    // 真机出现过「系统亮色下胶囊呈暗色材质」的异常——此日志输出 webview 实际
    // 感知的亮暗、根类与胶囊条计算背景（排查完可删）
    const diagBar = document.querySelector<HTMLElement>(".bar");
    const diag = diagBar
      ? ` | classes="${document.documentElement.className}" mediaDark=${window.matchMedia(
          "(prefers-color-scheme: dark)",
        ).matches} barBg=${getComputedStyle(diagBar).backgroundImage}/${getComputedStyle(diagBar).backgroundColor}`
      : "";
    invoke("ui_debug_log", { msg: `floating webview 就绪${diag}` }).catch(() => undefined);
    // 用户强制外观（亮/暗）：html 挂 theme class 切 CSS 变量；
    // 广播早于挂载会漏听，启动时主动读一次设置
    const applyTheme = (t: string) => {
      document.documentElement.classList.toggle("theme-light", t === "light");
      document.documentElement.classList.toggle("theme-dark", t === "dark");
      syncMaterial(); // 材质视图的明暗（appearance）跟随主题
    };
    invoke<{ appearance?: string }>("get_settings")
      .then((s) => applyTheme(s.appearance ?? "auto"))
      .catch(() => undefined);
    listen<string>("theme://appearance", (e) => applyTheme(e.payload)).catch(() => undefined);
    // OCR 独立窗口：取走 Rust 侧存好的识别文本（推送可能早于 webview 挂载）
    if (IS_OCR) {
      invoke<PendingView | null>("ocr_take_pending")
        .then((p) => {
          if (!p) return;
          // 新结果：重置测量/显示状态，确保面板必然重新显示
          ocrReadyRef.current = false;
          setOcrPinnedState(p.pinned);
          setMenu(null); // 新结果回收展开中的二级菜单（防陈旧菜单泄漏进新面板）
          setUsedTranslate(null); // 选中态回落到默认服务
          setUsedEngine(null);
          setHoverSuppress(true);
          // 导流带上了来源应用：结果窗存 Obsidian 的「来源」由此取名。
          // pid 同理：识图框选携带触发时的前台应用，存笔记/建卡/日历据此
          // 反查页面链接；文件选图/钉图再识别为 0（与「无来源」同口径）
          sourceAppRef.current = p.app;
          sourcePidRef.current = p.pid;
          setPhase({
            kind: "ocr",
            text: p.text,
            barcodes: p.barcodes ?? [],
            fromOcr: p.fromOcr,
            actionId: p.run?.id ?? null,
            output: "",
            streaming: false,
            error: null,
            expanded: false,
          });
          if (p.run?.id === "__extract") {
            // 提取信息：结果窗口本地从文本计算分组（日期/地点组异步补齐；
            // 智能提取开启时 AI 语义结果优先，见 showExtractPanel）
            showExtractPanel(p.text, p.pid, p.barcodes ?? []);
          } else {
            setPhase({
              kind: "ocr",
              text: p.text,
              barcodes: p.barcodes ?? [],
              fromOcr: p.fromOcr,
              actionId: p.run?.id ?? null,
              output: "",
              streaming: false,
              error: null,
              expanded: false,
              vision: p.vision,
              imagePath: p.image,
            });
            // 挂载兜底路径同样走视觉分流（推送早于监听就位时事件路径收不到
            // 广播，只能从这里拉 pending）：vision 优先看图，否则按文本动作
            if (p.vision) {
              runVision(p.image, p.run?.id ?? null, p.run?.service ?? undefined);
            } else if (p.run) {
              runAction(p.run.id, p.run.service ?? undefined, p.text);
            }
          }
        })
        .catch(() => undefined);
    }

    const unlisteners: Array<() => void> = [];
    // StrictMode（dev 双挂载）/ 快速重挂防护：cleanup 先于 listen().then 执行时，
    // 旧监听的 unlisten 永远进不了 unlisteners → 泄漏，事件回调从此跑两遍
    // （症状：captured 日志双份、show_floating_bar 双 invoke）。下方各 listen 的
    // then 里检查 cancelled：已清理则立即自行解绑。
    let listenCancelled = false;

    // ---- 划词会话生命周期（captured 分诊树 + dismiss）：拆至 ./useCaptureSession.ts ----

    // Windows 分离卡：弹层窗口的点击回传（动作执行统一在胶囊窗口）。
    // 事件经 emit_to 定向到本窗口，监听必须用窗口作用域——全局 listen()
    // 注册在 Any 上，连别的窗口的定向事件也会收到
    if (POPS_EXTERNAL) {
      getCurrentWebviewWindow()
        .listen<{ kind: string; key: string; rowY: number | null }>("floating://pick", (e) =>
          pickRef.current(e.payload),
        )
        .then((un) => {
          if (listenCancelled) un();
          else unlisteners.push(un);
        });
    }

    // 朗读结束（含自然播完）：图标复位。事件定向到发起朗读的窗口，
    // 胶囊与结果窗都可能发起，两窗口都监听（各只收到自己的）
    getCurrentWebviewWindow()
      .listen("tts://end", () => {
        setSpeaking(false);
        setBarSpeaking(false);
      })
      .then((un) => {
        if (listenCancelled) un();
        else unlisteners.push(un);
      });

    return () => {
      listenCancelled = true;
      unlisteners.forEach((u) => u());
    };
  }, []);

  // （OCR 窗口的定位+显示已改由尺寸测量 effect 在 resize 完成后链式触发，见下）

  // 朗读跟着内容走：换动作、重试、切原文都会让「正在听的」和「正在看的」对不上，
  // 一律掐掉（键只取动作 + 内容前缀，够区分又不至于每渲染都变）
  const speakKey =
    phase.kind === "ocr"
      ? `${phase.actionId ?? ""}|${(phase.output ?? phase.text).slice(0, 32)}`
      : "";
  useEffect(() => {
    if (!speaking) return;
    setSpeaking(false);
    invoke("tts_stop").catch(() => undefined);
    // speaking 有意不进依赖：只在内容键变化时判定，否则复位自身会再次触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speakKey]);

  // 朗读可用性的即时同步：设置页开关/装卸会广播 tts://changed（装卸与下载完成）
  // 或 settings://changed（保存设置，覆盖只切开关不装卸的路径），收到即重查状态，
  // 不必重开窗口。胶囊与结果窗都靠它决定「朗读」入口的显隐；不可用时若正在
  // 朗读，Rust 侧已停声，这里把图标态一并复位
  useEffect(() => {
    const sync = () =>
      invoke<{ enabled: boolean; installed: boolean }>("tts_status")
        .then((s) => {
          setTtsReady(s.enabled && s.installed);
          if (!s.enabled || !s.installed) {
            setSpeaking(false);
            setBarSpeaking(false);
          }
        })
        .catch(() => undefined);
    sync();
    const unTts = listen("tts://changed", sync);
    const unSettings = listen("settings://changed", sync);
    return () => {
      unTts.then((f) => f());
      unSettings.then((f) => f());
    };
  }, []);

  // 结果窗口尺寸模型（产品规范，与 floating.rs::apply_result_window_size 同一条规则）：
  // 宽高只有两个变化来源——用户拖动（记住尺寸）/ 外观配置预设；切换动作、
  // 流式输出、菜单开合均不改窗口大小位置；长结果在固定窗口内滚动。
  // 唯一例外是二级菜单展开——窗口向下生长「菜单高度」，收起即收回。
  // 窗口就绪链路：pending 消费后触发 ocr_window_ready（Rust 侧先落用户尺寸再定位显示）
  useEffect(() => {
    if (!IS_OCR) return;
    if (phase.kind !== "ocr" && phase.kind !== "extract") return;
    if (ocrReadyRef.current) return;
    ocrReadyRef.current = true;
    invoke("ocr_window_ready").catch(() => undefined);
  }, [phase]);

  // 溢出收纳计算（§B.5.1）：在隐形测算行上逐项量宽，一次求出「恰好放得下」
  // 的可见数——确定性求解，幂等无循环。此前的 ±1 迭代在临界宽度遇上宽胶囊
  // （放回后仍溢出 → 收纳 → 再放回）会互振，触发 React 嵌套更新上限
  // （Maximum update depth exceeded）。注意不能用 scrollWidth 判富余——
  // 内容放得下时恒等于 clientWidth，必须逐项量宽
  useLayoutEffect(() => {
    const row = actionsRowRef.current;
    const measure = measureRowRef.current;
    if (!row || !measure) return;
    const rowW = row.clientWidth;
    if (rowW <= 0) return;
    const widths = Array.from(measure.children).map(
      (c) => (c as HTMLElement).getBoundingClientRect().width,
    );
    const n = rowActions.length;
    const moreW = widths[n] ?? 0; // 测算行末位 = 「更多」钮占位（宽度常数）
    let acc = 0;
    let fit = 0;
    for (let i = 0; i < n; i++) {
      const extra = i < n - 1 ? moreW : 0; // 非末项需要给「更多」钮留位
      if (acc + widths[i] + extra <= rowW - 2) {
        acc += widths[i];
        fit = i + 1;
      } else break;
    }
    const target = n - fit;
    if (target !== ocrOverflow) setOcrOverflow(target);
  });
  // 溢出重测的触发源：RO 必须观察「当前」行节点——phase 重挂载会换新节点，
  // 挂载期一次性 observe 会在第一次收起/重开后观察已卸载的旧节点，此后窗口
  // 缩放永远不再触发重测（症状：拖小窗口动作被截断，划一下鼠标才收进「更多」），
  // 故用 ref 回调随节点重挂观察器；窗口 resize 监听再兜一层
  const actionsRowRoRef = useRef<ResizeObserver | null>(null);
  const measureRowRef = useRef<HTMLDivElement | null>(null);
  const attachActionsRow = useCallback((node: HTMLDivElement | null) => {
    actionsRowRef.current = node;
    actionsRowRoRef.current?.disconnect();
    actionsRowRoRef.current = null;
    if (node) {
      const ro = new ResizeObserver(() => setOcrTick((t) => t + 1));
      ro.observe(node);
      actionsRowRoRef.current = ro;
    }
  }, []);

  useEffect(() => {
    const onResize = () => setOcrTick((t) => t + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 行侧横向 chips 定位（§B.5.3）：右缘距触发胶囊左缘 6px、与胶囊垂直居中；
  // 限宽 = 胶囊左缘 − 面板左缘 − 14px（左呼吸 8 + 缝 6），超限换行、行右对齐；
  // 不压动作行（限位 = 面板高 − 行高 31.5 − 呼吸）、不顶出面板上缘。
  // 胶囊堆是底部锚定——面板高度一变，胶囊相对面板顶部就会移位，chips 必须跟着
  // 重摆，故除状态依赖外还挂面板 RO + 窗口 resize（抽成函数供多处触发）
  const placeRailChips = () => {
    if (!IS_OCR || !menu?.startsWith("pmenu:") || ocrOverflow <= 0) return;
    const panel = ocrPanelRef.current;
    const chips = railChipsRef.current;
    if (!panel || !chips) return;
    const pill = panel.querySelector<HTMLElement>(`.rail [data-pill="${menu.slice(6)}"]`);
    if (!pill) return;
    const pn = panel.getBoundingClientRect();
    const pr = pill.getBoundingClientRect();
    chips.style.maxWidth = Math.max(120, pr.left - pn.left - 14) + "px";
    const ch = chips.offsetHeight;
    chips.style.right = pn.right - pr.left + 6 + "px";
    let top = pr.top - pn.top + pr.height / 2 - ch / 2;
    const maxBottom = pn.height - 44;
    if (top + ch > maxBottom) top = maxBottom - ch;
    if (top < 8) top = 8;
    chips.style.top = top + "px";
    chips.style.left = "";
    chips.style.bottom = "";
  };

  // ⌄ 槽位子菜单摆位（§B.5.3 同规则）：左缘对齐触发槽位（越界右缘钳回内容区）、
  // 底边距动作行上缘 8px；限宽换行向上生长，限高内滚兜底
  const placeMenuSlotChips = () => {
    if (!IS_OCR) return;
    if (menu !== "translate" && menu !== "search" && menu !== "obsidian" && menu !== "anki")
      return;
    const panel = ocrPanelRef.current;
    const slot = panel?.querySelector<HTMLElement>(".ocr-menu-slot") ?? null;
    const trigSlot =
      panel
        ?.querySelector(`.ocr-actions [data-trig="${menu}"]`)
        ?.closest<HTMLElement>(".action-slot") ?? null;
    const row = actionsRowRef.current;
    if (!panel || !slot || !trigSlot || !row) return;
    const pn = panel.getBoundingClientRect();
    const tr = trigSlot.getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    slot.style.maxWidth = Math.max(160, pn.width - 26) + "px";
    slot.style.maxHeight = Math.max(120, rr.top - pn.top - 16) + "px";
    const cw = slot.offsetWidth;
    const ch = slot.offsetHeight;
    let left = tr.left - pn.left;
    left = Math.min(Math.max(13, left), Math.max(13, pn.width - 13 - cw));
    slot.style.left = left + "px";
    slot.style.top = Math.max(8, rr.top - pn.top - 8 - ch) + "px";
    slot.style.right = "";
    slot.style.bottom = "";
  };

  useLayoutEffect(() => {
    if (!IS_OCR || menu === null) return;
    if (menu.startsWith("pmenu:")) subLeftAtRef.current = null; // 子菜单重新展开：划出计时作废
    placeRailChips();
    placeMenuSlotChips();
    const placeAll = () => {
      placeRailChips();
      placeMenuSlotChips();
    };
    const panel = ocrPanelRef.current;
    const ro = panel ? new ResizeObserver(placeAll) : null;
    if (panel && ro) ro.observe(panel);
    window.addEventListener("resize", placeAll);
    // 胶囊堆入场动画收尾时复核摆位：入场位移进行中量触发胶囊会带上 ≤3px
    // 偏移，而 hover「已开即切」能在 150ms 内就开出 pmenu，不能赌用户手速
    const rail = panel?.querySelector<HTMLElement>(".pop.overflow.rail") ?? null;
    rail?.addEventListener("animationend", placeAll);
    return () => {
      rail?.removeEventListener("animationend", placeAll);
      ro?.disconnect();
      window.removeEventListener("resize", placeAll);
    };
  }, [menu, phase, ocrOverflow, ocrStick]);

  // 分离卡布局：窗口 = 胶囊与已展开二级卡片的并集 + 四周 FLOAT_PAD 透明留白。
  // 二级卡片锚在触发点左缘/左下向右生长，贴屏幕右缘翻转为右对齐触发点；
  // 翻转时窗口向左扩展，bar 的 margin-left 随之补偿——胶囊像素不动。
  // 落位以 show/resize 返回的实际窗口位置为准（Rust 钳制可能改写目标值）。
  // 依赖含实体识别结果（dateHits/placeHits）：上下文按钮是「胶囊先出、命中补进」
  // 的渐进出现，会改变胶囊宽度——不重测窗口的话新按钮会被顶出窗口右边界（缺一半）
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;

    // 先重置为「胶囊单独在窗口 (FLOAT_PAD,FLOAT_PAD)」量自然尺寸
    bar.style.marginLeft = `${FLOAT_PAD}px`;
    bar.style.width = "max-content";
    bar.style.flex = "0 0 auto";
    bar.style.height = "auto";
    const barRect = bar.getBoundingClientRect();
    const barW = Math.ceil(barRect.width);
    const barH = Math.ceil(barRect.height);

    type Card = { el: HTMLElement; x: number; y: number; w: number; h: number };
    const cards: Card[] = [];
    const measure = (el: HTMLElement) => {
      el.style.width = "max-content";
      const r = el.getBoundingClientRect();
      return { w: Math.ceil(r.width), h: Math.ceil(r.height) };
    };

    // bar 当前屏幕坐标 = 上次窗口落位 + 上次 bar 窗口内偏移；
    // 屏幕矩形缺失（尚未回读/拖拽跨屏未刷新）时不翻转，退化向右/向下生长
    const barScreen = winPosRef.current
      ? {
          x: winPosRef.current.x + barInWinRef.current.x,
          y: winPosRef.current.y + barInWinRef.current.y,
        }
      : null;
    const scr = screenRef.current;
    const anchored = (trigL: number, trigR: number, w: number) => {
      let x = trigL;
      if (barScreen && scr && barScreen.x + x + w > scr.right - 8) {
        x = trigR - w; // 贴右缘：翻转为右对齐触发点，向左生长
      }
      return x;
    };

    const panelOpen = menu === "overflow" || !!menu?.startsWith("pmenu:");
    const panel = panelOpen ? overflowRef.current : null;
    const drop = menu && menu !== "overflow" ? menuPopRef.current : null;

    if (panel) {
      const { w, h } = measure(panel);
      const trig = document.querySelector<HTMLElement>('[data-trig="overflow"]');
      const tl = trig ? trig.getBoundingClientRect().left - barRect.left : 0;
      const trR = trig ? trig.getBoundingClientRect().right - barRect.left : barW;
      cards.push({ el: panel, x: anchored(tl, trR, w), y: barH + CARD_GAP, w, h });
    }
    if (drop && menu) {
      const { w, h } = measure(drop);
      const trig = document.querySelector<HTMLElement>(`[data-trig="${menu}"]`);
      if (trig) {
        // 锚「整个动作项」而非 16px 的 ⌄ 按钮——否则菜单会偏右，不是「一级菜单正下方」
        const item =
          trig.closest<HTMLElement>(".action-slot") ?? trig.closest<HTMLElement>(".pitem") ?? trig;
        const tr = item.getBoundingClientRect();
        if (menu.startsWith("pmenu:") && panel) {
          // 行内二级 = 行侧弹出（NSMenu 心智）：默认从面板右缘向右弹，
          // 窗口右缘放不下则向左弹回面板左缘（面板贴右缘翻转后必走此支）。
          // 起算点必须用面板边缘而非行矩形——行两侧内缩着面板 padding，
          // 按行算会把 CARD_GAP 吃掉、二级与面板贴死甚至叠 1px。
          // 也不能级联在面板下方——竖排面板限高内滚（overflow-y），子卡若是
          // 面板的 DOM 子元素会被裁切，故提升到窗口层级、按行坐标横向定位
          const pr = panel.getBoundingClientRect();
          const base = cards[0];
          const panelL = base.x;
          const panelR = base.x + (pr.right - pr.left);
          const rowT = base.y + (tr.top - pr.top);
          const isChips = drop.classList.contains("hchips"); // 固定小集合（Obsidian 目标）用横排 chips
          const gap = isChips ? 6 : CARD_GAP;
          let x = panelR + gap;
          let mirrored = false;
          if (barScreen && scr && barScreen.x + x + w > scr.right - 8) {
            x = panelL - gap - w;
            mirrored = true;
          }
          // 方向示能（§B.2.4）：行侧触发符跟随实际弹出方向 ›/‹
          const trigBtn = document.querySelector<HTMLElement>(`[data-trig="${menu}"]`);
          if (trigBtn) trigBtn.dataset.flip = mirrored ? "1" : "0";
          // chips 与所在行垂直居中；竖排菜单保持行顶对齐
          cards.push({
            el: drop,
            x,
            y: isChips ? rowT + tr.height / 2 - h / 2 : rowT,
            w,
            h,
          });
        } else {
          cards.push({
            el: drop,
            x: anchored(tr.left - barRect.left, tr.right - barRect.left, w),
            y: barH + CARD_GAP,
            w,
            h,
          });
        }
      }
    }

    const minX = Math.min(0, ...cards.map((c) => c.x));
    const maxR = Math.max(barW, ...cards.map((c) => c.x + c.w));
    const maxB = Math.max(barH, ...cards.map((c) => c.y + c.h));
    const tw = Math.ceil(maxR - minX) + 2 * FLOAT_PAD;
    const th = Math.ceil(maxB) + 2 * FLOAT_PAD; // 卡片恒在胶囊下方（minY = 0）

    // 窗口内偏移：翻转（minX < 0）时胶囊右移补偿，屏幕坐标不变
    bar.style.marginLeft = `${FLOAT_PAD - minX}px`;
    for (const c of cards) {
      c.el.style.left = `${c.x - minX + FLOAT_PAD}px`;
      c.el.style.top = `${c.y + FLOAT_PAD}px`;
    }

    // 卡片矩形已落定：随窗口落位命令同趟上送材质摆位（macOS；Windows 传 null
    // 走 Rust 空操作）。读 getBoundingClientRect 会同步 flush 布局，此处矩形即终值
    const materialPayload = materialActive
      ? { cards: materialCards(), dark: materialDark() }
      : { cards: null, dark: false };

    // 窗口目标位置：保持胶囊屏幕坐标不变；面板贴屏底放不下时整窗上移
    let wx: number | null = null;
    let wy: number | null = null;
    if (barScreen && scr) {
      wx = barScreen.x - (FLOAT_PAD - minX);
      wy = barScreen.y - FLOAT_PAD;
      if (wy + th > scr.bottom - 8) wy = scr.bottom - 8 - th;
      if (wy < scr.top + 8) wy = scr.top + 8;
    }

    const settle = (pos: WindowPos) => {
      winPosRef.current = pos;
      barInWinRef.current = { x: FLOAT_PAD - minX, y: FLOAT_PAD };
    };
    const sizeKey = `${tw}x${th}`;
    const posKey = wx == null || wy == null ? "anchor" : `${Math.round(wx)}:${Math.round(wy)}`;
    // 材质签名：卡片矩形/明暗任一变化都要跟上材质视图。窗口尺寸/位置不变时
    // resize 不触发（如搜索⌄→翻译⌄切换，两菜单宽高几乎一致）——材质视图会
    // 留在旧菜单位置成灰色空面板、新菜单背后反而无材质，此分支补独立同步
    const materialSig = materialActive
      ? JSON.stringify([materialPayload.cards, materialPayload.dark])
      : "";
    if (pending) {
      lastSizeRef.current = sizeKey;
      lastMaterialSigRef.current = materialSig;
      // 显示时诊断（排查「亮色系统下胶囊呈暗材质」）：此刻的 CSS 背景/亮暗感知
      const diagBar = barRef.current;
      if (diagBar) {
        const cs = getComputedStyle(diagBar);
        invoke("ui_debug_log", {
          msg: `show: classes="${document.documentElement.className}" mediaDark=${window.matchMedia(
            "(prefers-color-scheme: dark)",
          ).matches} barBg=${cs.backgroundImage}/${cs.backgroundColor} cards=${materialPayload.cards?.length ?? 0} dark=${materialPayload.dark}`,
        }).catch(() => undefined);
      }
      invoke<WindowPos>("show_floating_bar", {
        x: pending.x,
        y: pending.y,
        width: tw,
        height: th,
        // 截图胶囊：传框选矩形，Rust 按右下角锚定（place_rect）；普通划词传 null
        snipRect: pending.rect ?? null,
        ...materialPayload,
      })
        .then((pos) => {
          if (capturedAtRef.current > 0) {
            invoke("ui_debug_log", {
              msg: `⏱ 前端段（事件→窗口已显示）：${(performance.now() - capturedAtRef.current).toFixed(0)}ms`,
            }).catch(() => undefined);
            capturedAtRef.current = 0;
          }
          settle(pos);
        })
        .catch(() => undefined)
        .finally(() => setPending(null));
    } else if (sizeKey !== lastSizeRef.current || posKey !== lastPosKeyRef.current) {
      lastSizeRef.current = sizeKey;
      lastPosKeyRef.current = posKey;
      lastMaterialSigRef.current = materialSig;
      invoke<WindowPos>("resize_floating", { width: tw, height: th, x: wx, y: wy, ...materialPayload })
        .then(settle)
        .catch(() => undefined);
    } else if (materialSig !== lastMaterialSigRef.current) {
      lastMaterialSigRef.current = materialSig;
      syncMaterial();
    }
  }, [phase, pending, menu, flashId, dateHits, placeHits]);

  // 底边拖拽：仅调高度（单独的向下/向上拖动）
  const startResultResizeV = (e: ReactMouseEvent) => {
    if (!IS_OCR) return;
    e.preventDefault();
    e.stopPropagation();
    const sh = window.innerHeight;
    const sy = e.clientY;
    const onMove = (ev: MouseEvent) => {
      const h = Math.max(200, Math.min(800, sh + ev.clientY - sy));
      invoke("set_result_window_size", {
        width: window.innerWidth,
        height: h,
      }).catch(() => undefined);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      invoke("persist_result_window_state").catch(() => undefined);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startResultResize = (e: ReactMouseEvent) => {
    if (!IS_OCR) return;
    e.preventDefault();
    e.stopPropagation();
    // 立即进入手动尺寸模式：stage 铺满窗口、内容随窗口重排
    //（若等下次 pending 同步才生效，拖拽期间表面不跟随，四角呈直角）
    const sw = window.innerWidth;
    const sh = window.innerHeight;
    const sx = e.clientX;
    const sy = e.clientY;
    const onMove = (ev: MouseEvent) => {
      const w = Math.max(320, Math.min(560, sw + ev.clientX - sx));
      const h = Math.max(200, Math.min(800, sh + ev.clientY - sy));
      invoke("set_result_window_size", { width: w, height: h }).catch(() => undefined);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      invoke("persist_result_window_state").catch(() => undefined);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // 原文区/结果区分割条：拖动改原文区自定义高度（窗口总高不动，结果区 flex
  // 让位）。方向 = 线跟着光标走：上拖原文减矮、下拖原文增高。写 inline height
  // 而非 max-height——class 的 max-height 带 240ms 过渡，拖动时高度永远在追
  // 过渡（橡皮筋滞后，实测很卡）；inline height 无过渡即时跟随，内容短于拖动
  // 高度时区域也保持拖到的尺寸（分割条的常规手感）。rAF 合帧：mousemove 高频
  // 触发整树重渲染，按帧合并只渲染最后一次。下限保两行原文，上限保结果区 +
  // 动作行最少 ≈190px。拖动即脱离两档预设（expanded 归 false），chevron 点
  // 预设 / 双击分割条清除，回到折叠 75 / 展开 220 两档
  const startSourceSplit = (e: ReactMouseEvent) => {
    if (!IS_OCR) return;
    e.preventDefault();
    e.stopPropagation();
    const wrap = (e.currentTarget as HTMLElement).parentElement; // .ocr-source-wrap
    const main = wrap?.closest(".ocr-main");
    if (!wrap || !main) return;
    const sy = e.clientY;
    const startTotal = wrap.offsetHeight;
    const maxTotal = Math.max(120, main.clientHeight - 190);
    let raf = 0;
    let latest = startTotal;
    const onMove = (ev: MouseEvent) => {
      latest = Math.round(Math.min(maxTotal, Math.max(56, startTotal + (ev.clientY - sy))));
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        setSourceH(latest);
      });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
        setSourceH(latest);
      }
    };
    setPhase((p) => (p.kind === "ocr" ? { ...p, expanded: false } : p));
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // 关闭结果窗口：隐藏（划词/识图结果窗口共用），保留钉住偏好
  const closeResultWindow = () => {
    // 收起只关窗：钉住是用户的长期偏好（点钉按钮才改），不因收起被抹掉
    // 朗读必须先掐：窗没了声音还在放，用户找不到任何停止入口
    invoke("tts_stop").catch(() => undefined);
    setSpeaking(false);
    invoke("hide_ocr_window").catch(() => undefined);
    setPhase({ kind: "bar" });
  };

  // 结果窗口键盘闭环：Esc 关窗、⌘P 切换钉住、⌘W 关窗（Bob 同款）。
  // 窗口默认不抢焦点，点击面板任意处即聚焦，之后快捷键生效
  useEffect(() => {
    if (!IS_OCR) return;
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") {
        closeResultWindow();
      } else if (meta && e.key.toLowerCase() === "p") {
        e.preventDefault();
        const next = !ocrPinnedRef.current;
        setOcrPinnedState(next);
        invoke("set_ocr_pinned", { pinned: next }).catch(() => undefined);
      } else if (meta && e.key.toLowerCase() === "w") {
        e.preventDefault();
        closeResultWindow();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 动作按钮的短暂文字反馈（已复制 / 已打开 / 不支持…）
  const flash = (id: string, msg: string) => {
    setFlashId(id);
    setFlashMsg(msg);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlashId(null), 1200);
  };

  /** 交接类动作的收场规则（搜索 / 链接 / 邮件 / 日历 / 地图 / 位置）。判据是「注意力有没有
   *  交给别的 app」，不是逐个动作打点：成功 → 收起胶囊（用户已经在看新打开的窗口，胶囊留在
   *  那儿只是盖住内容的残留浮层），回执改走全局 toast——胶囊一走，挂在按钮上的 flash 就没人
   *  看得见了，与 obsidian 那条「面板收起后 flash 等于无提示」同一理由。失败 → 胶囊留在原地
   *  给行内回执，因为下一步就是重试或换个动作，胶囊正好是那块操作面板。
   *  结果窗与钉图不在规则内：阅读现场和钉住语义不该被一次外部打开牵连，保持现状。 */
  const handoff = (id: string, ok: boolean, msg: string) => {
    if (!ok || IS_OCR || IS_PIN) {
      flash(id, msg);
      return;
    }
    toast(msg);
    invoke("hide_floating_bar").catch(() => undefined);
    // 与 selection://dismiss 同一套收场：弹层窗口随 hide_floating_bar 隐藏，菜单状态同步复位
    if (POPS_EXTERNAL) setMenu(null);
    setPhase({ kind: "bar" });
  };

    const runAction = (
      id: string,
      serviceOverride?: string,
      sourceOverride?: string,
      targetOverride?: string,
    ) => {
    const action = liveRef.current.registry.find((a) => a.id === id);
    if (!action) return;
    // 动作文本源：显式指定（划词结果导流时由 pending 带入）> OCR 面板用识别文本 > 普通划词用选中文本
    const source = sourceOverride ?? (phase.kind === "ocr" ? phase.text : text);
    // 视觉分流：识图 pending 未带识别文本（vision 标志），识图的翻译/解释/
    // 总结直接看图驱动模型（按钮触发路径，phase 为当前渲染值）。机器翻译
    // 服务收不了图：runVision 内统一分流（按钮/自动两条路径共用）
    if (
      phase.kind === "ocr" &&
      phase.vision &&
      !source.trim() &&
      phase.imagePath &&
      (action.kind === "ai" || id === "translate")
    ) {
      runVision(phase.imagePath, id, serviceOverride);
      return;
    }
    if (!source.trim()) return;


    // 本地动作：不经 AI，前端即时完成
    if (action.kind === "local") {
      // 注意：不得叫 t——与 i18n 取词函数 t 重名会遮蔽
      const trimmed = source.trim();

      if (id === "shelf") {
        // 入架：来源页面链接按选区来源 pid 现查（仅网页场景有值，与 Obsidian/Anki 同规则）
        invoke<string | null>("frontmost_web_url", { pid: sourcePidRef.current })
          .catch(() => null)
          .then((pageUrl) =>
            invoke<{ id: number; count: number; duplicate: boolean; dropped: boolean }>("shelf_add", {
              text: trimmed,
              sourceApp: sourceAppRef.current,
              sourceUrl: pageUrl ?? null,
            }),
          )
          .then((r) => {
            // 胶囊随即收起（不打断继续阅读）；反馈走全局 toast——flash 挂在已卸载的按钮上等于无提示
            toast(
              r.duplicate
                ? t("shelf.addedDuplicate")
                : r.dropped
                  ? t("shelf.addedDropped")
                  : t("shelf.added", { count: r.count }),
            );
            invoke("hide_floating_bar").catch(() => undefined);
            setPhase({ kind: "bar" });
          })
          .catch(() => toast(t("shelf.addFailed"), "err"));
        return;
      }

      if (id === "copy") {
        navigator.clipboard.writeText(trimmed).catch(() => undefined);
        flash(id, t("floating.copied"));
        return;
      }

      if (id === "search") {
        if (!defaultEngine) {
          flash(id, t("floating.engineMissing"));
          return;
        }
        openEngine(defaultEngine, trimmed);
        return;
      }

      if (id === "speak") {
        // 朗读选中文本：再点同一颗按钮 = 停止（与结果窗朗读钮同语义）。
        // 入口已在 ttsReady 时才渲染，报错兜底给下载指引
        if (barSpeaking) {
          setBarSpeaking(false);
          invoke("tts_stop").catch(() => undefined);
          return;
        }
        setBarSpeaking(true);
        invoke("tts_speak", { text: trimmed, lang: "auto" }).catch((e) => {
          setBarSpeaking(false);
          const msg = String(e);
          toast(msg.includes("尚未安装") ? t("floating.ttsMissing") : msg);
        });
        return;
      }

      if (id === "dict") {
        // 本机词库直查（ADR-12，毫秒级、不联网）。胶囊上点击先导流到结果窗再执行：
        // 结果落进既有窗口，钉图/朗读/复制/存 Obsidian 与 Anki 背面全都免费可用
        if (phase.kind !== "ocr" && sourceOverride === undefined) {
          invoke("push_selection_result", {
            text: source,
            actionId: id,
            service: null,
            pid: sourcePidRef.current,
            sourceApp: sourceAppRef.current,
          }).catch(() => undefined);
          invoke("hide_floating_bar").catch(() => undefined);
          setPhase({ kind: "bar" });
          return;
        }
        // 领走本轮运行号：结果落定前若上一条 AI 流还在吐字，一并作废（与机翻同规则）。
        // 标志位必须自己置回来——旧流的回调遇到 runId 不符会提前 return，不会复位它，
        // 卡住的 true 会让结果窗的 dismiss 一直被当成「任务进行中」误拦
        const runId = ++runIdRef.current;
        streamingRef.current = true;
        const word = trimmed.length > 24 ? `${trimmed.slice(0, 24)}…` : trimmed;
        invoke<DictEntry | null>("dict_lookup", { text: trimmed })
          .then((entry) => {
            if (runIdRef.current !== runId) return;
            streamingRef.current = false;
            const out = entry ? formatDictEntry(entry) : t("dict.miss", { word });
            setPhase((p) =>
              p.kind === "ocr"
                ? { ...p, actionId: id, output: out, streaming: false, error: null, plain: false }
                : p,
            );
          })
          .catch(() => {
            if (runIdRef.current !== runId) return;
            streamingRef.current = false;
            flash(id, t("floating.dictFailed"));
          });
        return;
      }

      if (id === "path") {
        // 再走一次判据（而不是直接发 trimmed）：动作行可能来自钉图/结果窗里被编辑过
        // 的文本，交给 Rust 的必须是规范化过的路径形态，且非路径输入不该发起执行
        const p = extractPath(trimmed);
        if (!p) return;
        invoke<PathOutcome>("open_local_path", { path: p })
          .then((r) => handoff(id, r.startsWith("opened"), t(PATH_OUTCOME_KEYS[r])))
          .catch(() => handoff(id, false, t("path.failed")));
        return;
      }

      if (id === "link") {
        const url = extractUrl(trimmed);
        if (!url) return;
        invoke("open_url", { url })
          .then(() => handoff(id, true, t("floating.opened")))
          .catch(() => handoff(id, false, t("floating.openFailed")));
        return;
      }

      if (id === "email") {
        const addr = extractEmail(trimmed);
        if (!addr) return;
        invoke("open_url", { url: `mailto:${addr}` })
          .then(() => handoff(id, true, t("floating.mailOpened")))
          .catch(() => handoff(id, false, t("floating.openFailed")));
        return;
      }

      if (id === "tel") {
        const num = extractTel(trimmed);
        if (!num) return;
        navigator.clipboard.writeText(num).catch(() => undefined);
        flash(id, t("floating.copiedValue", { value: num }));
        return;
      }

      if (id === "code") {
        const code = extractCode(trimmed);
        if (!code) return;
        navigator.clipboard.writeText(code).catch(() => undefined);
        flash(id, t("floating.copiedValue", { value: code }));
        return;
      }

      if (id === "date") {
        const hit = dateHits[0];
        if (!hit) return;
        // 胶囊直出也要页面 URL（按选区来源 pid 现查，与提取面板同规则）
        invoke<string | null>("frontmost_web_url", { pid: sourcePidRef.current })
          .catch(() => null)
          .then((pageUrl) =>
            openInCalendar(hit, trimmed, (ok) => handoff(id, ok, t(ok ? "floating.calendarOpened" : "floating.openFailed")), pageUrl ?? undefined),
          );
        return;
      }

      if (id === "addr") {
        const place = placeHits[0];
        if (!place) return;
        invoke("open_url", { url: `maps://?q=${encodeURIComponent(place)}` })
          .then(() => handoff(id, true, t("floating.mapOpened")))
          .catch(() => handoff(id, false, t("floating.openFailed")));
        return;
      }

      if (id === "obsidian") {
        const cfg = obsidianCfg;
        // 反馈走全局 toast 而非按钮 flash：从收纳面板发起时面板先收起，
        // flash 挂在已卸载的按钮上等于无提示（全局 toast 窗口不受影响）
        if (!cfg?.vaultPath) {
          toast(t("floating.vaultMissing"), "err");
          return;
        }
        const target = targetOverride ?? "note";
        const now = new Date();
        const p2 = (n: number) => String(n).padStart(2, "0");
        const date = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
        const time = `${p2(now.getHours())}:${p2(now.getMinutes())}`;
        // 来源未知（架窗导流没有来源应用）时不把「未知应用」写进笔记：{source} 渲染为空
        // （与 Anki 分支同一口径，宁缺毋错）
        const srcRaw = appNameFrom(sourceAppRef.current);
        const src = srcRaw === t("floating.unknownApp") ? "" : srcRaw;
        // 日记文件名按用户配置的 Daily Notes 格式展开（yyyy/YYYY・MM・dd/DD），缺 .md 后缀补上
        const base = (cfg.dailyFileName || "yyyy-MM-DD")
          .replaceAll(/yyyy/gi, String(now.getFullYear()))
          .replaceAll("MM", p2(now.getMonth() + 1))
          .replaceAll(/dd/gi, p2(now.getDate()));
        const fname = base.endsWith(".md") ? base : `${base}.md`;
        const dailyRel = [cfg.dailyFolder.replace(/^\/+|\/+$/g, ""), fname]
          .filter(Boolean)
          .join("/");
        // 保存内容择优：结果窗里已有 AI 结果时存「原文 + 动作结果」——只有结论没有
        // 引文，回看时不知道解释的是什么；动作名（解释/翻译/总结/自定义动作名）作
        // 小标题，byId 同时覆盖内置与自定义注册表。任务例外：待办本身来自选中文本，
        // 塞进 AI 结果反而不可执行，恒存原文
        const ocr =
          phase.kind === "ocr" && phase.actionId && phase.output && !phase.error ? phase : null;
        const def = ocr ? byId(ocr.actionId ?? "") : undefined;
        const body =
          ocr && def
            ? `**${t("floating.obsidianOriginal")}：**\n${source}\n\n**${actionLabel(def)}：**\n${ocr.output}`
            : source;

        // 来源页面 URL（{link}）：按选区来源 pid 反查浏览器当前地址——仅网页场景
        // 有效，非网页应用返回 null，{link} 落空串；查询失败同样按空处理
        invoke<string | null>("frontmost_web_url", { pid: sourcePidRef.current })
          .catch(() => null)
          .then((pageUrl) => {
            const link = pageUrl ?? "";

            // 存任务：写入任务目标文件（空 = 当日日记）。{due} 取选中文本里的日期实体
            //（detect_dates µs 级，用时重检——与「提取信息」面板同一模式，不跨窗口传状态）；
            // {dueTag} = "📅 日期" 或空，模板用它占位即可在无日期时整段省略
            if (target === "task") {
              const rel = cfg.taskFile.trim() ? cfg.taskFile.trim() : dailyRel;
              const oneLine = source.replace(/\s*\n\s*/g, " ").trim();
              invoke<DateHit[]>("detect_dates", { text: oneLine })
                .then((hits) => {
                  const h = (hits ?? [])[0];
                  const d = h ? new Date(h.unix * 1000) : null;
                  const due = d
                    ? `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
                    : "";
                  const dueTag = d ? `📅 ${due}` : "";
                  const line = cfg.taskTemplate
                    .replaceAll("{text}", oneLine)
                    .replaceAll("{due}", due)
                    .replaceAll("{dueTag}", dueTag)
                    .replaceAll("{link}", link);
                  invoke("obsidian_append", { relPath: rel, content: line })
                    .then(() => toast(t("floating.savedTask")))
                    .catch(() => toast(t("floating.obsidianFailed"), "err"));
                })
                .catch(() => toast(t("floating.obsidianFailed"), "err"));
              return;
            }

            // 存卡片：一卡一文件写入知识卡目录，文件名 = 选中文本首行清理后截 20 字
            //（非法文件名字符剔除，超长截断，空选区回退时间戳命名）。
            // {link} 条件行：未取到链接时整行省略（避免留下空引用行）
            if (target === "card") {
              const first = source.split("\n").map((s) => s.trim()).find(Boolean) ?? "";
              const safe = first
                .replace(/[/\\:*?"<>|#^[\]]/g, " ")
                .replace(/\s+/g, " ")
                .trim();
              const title =
                Array.from(safe).slice(0, 20).join("") ||
                t("floating.cardFallbackName", { date, time: time.replace(":", "") });
              const rel = [cfg.cardFolder.replace(/^\/+|\/+$/g, ""), `${title}.md`]
                .filter(Boolean)
                .join("/");
              // 多行正文前缀同样从卡片模板推导（见下方存笔记的说明）
              const cardPrefix = lastLinePrefix(cfg.cardTemplate);
              const content = cfg.cardTemplate
                .split("\n")
                .filter((ln) => link || !ln.includes("{link}"))
                .join("\n")
                .replaceAll("{date}", date)
                .replaceAll("{time}", time)
                .replaceAll("{source}", src)
                .replaceAll("{link}", link)
                // {title} = 卡片文件名（选中文本首行清理后截 20 字），callout 标题用；
                // 必须在 {text} 之前替换——正文里若含字面量 {title} 不应被误填
                .replaceAll("{title}", title)
                .replaceAll("{text}", body.split("\n").join("\n" + cardPrefix));
              invoke("obsidian_append", { relPath: rel, content: content })
                .then(() => toast(t("floating.savedCard", { title })))
                .catch(() => toast(t("floating.obsidianFailed"), "err"));
              return;
            }

            // 存笔记（默认）：摘录块追加当日日记。多行正文的逐行前缀取模板 {text}
            // 所在行的引用前缀（如 "  > " / "    | "）——此前固定补 "> "，0 缩进的续行
            // 会把列表项的嵌套截断：续行落在列表外，Obsidian 折叠箭头收不进正文。
            // 分段间补空行（前缀会同步续上引用符，引用块保持连续）。
            // {link} 条件行：未取到链接时整行省略（避免留下空引用行）
            const excerptPrefix = lastLinePrefix(cfg.excerptTemplate);
            const excerpt = cfg.excerptTemplate
              .split("\n")
              .filter((ln) => link || !ln.includes("{link}"))
              .join("\n")
              .replaceAll("{date}", date)
              .replaceAll("{time}", time)
              .replaceAll("{source}", src)
              .replaceAll("{link}", link)
              .replaceAll("{text}", body.split("\n").join("\n" + excerptPrefix));
            invoke("obsidian_append", { relPath: dailyRel, content: excerpt })
              .then(() => toast(t("floating.savedFile", { name: fname })))
              .catch(() => toast(t("floating.obsidianFailed"), "err"));
          });
        return;
      }

      if (id === "anki") {
        const cfg = ankiCfg;
        // 反馈走全局 toast 而非按钮 flash：从菜单/收纳面板发起时浮层先收起，
        // flash 挂在已卸载的按钮上等于无提示（与 Obsidian 分支同一理由）
        if (!cfg?.deck) {
          // deck 空 = 尚未配置（不是连接失败）：文案说清去哪配置
          toast(t("floating.ankiNotConfigured"), "err");
          return;
        }
        const now = new Date();
        const p2 = (n: number) => String(n).padStart(2, "0");
        const date = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
        const time = `${p2(now.getHours())}:${p2(now.getMinutes())}`;
        // 来源未知（pid 拿不到应用名）时不把「未知应用」写进卡：{source} 渲染为
        // 空，模板条件块自动省略「来源：」整块，标签同样不带——宁缺毋错
        const srcRaw = appNameFrom(sourceAppRef.current);
        const src = srcRaw === t("floating.unknownApp") ? "" : srcRaw;
        // 背面内容的字段 HTML：与结果窗的渲染决策同构（plain 纯文本 / 翻译拆
        // 主译+附注后走 markdown / 其余 AI 动作整段 markdown），面板里什么样
        // 卡里就什么样。空串 = 胶囊直建或无输出——背面留空，符合 Anki「先存卡、
        // 复习时再补释义」的挖卡习惯，避免正面背面同文
        let backHtml = "";
        if (phase.kind === "ocr" && phase.actionId && phase.output && !phase.error) {
          if (phase.plain) {
            backHtml = nl2br(phase.output);
          } else if (phase.actionId === "translate") {
            const tr = splitTranslate(phase.output);
            backHtml = ankiMathHtml(tr.main) + (tr.notes ? ankiMathHtml(tr.notes) : "");
          } else {
            backHtml = ankiMathHtml(phase.output);
          }
        }
        // 牌组由下方「牌组×类型」路由决定（⌄ 显式指定或按划词长短）
        const tags = cfg.tags
          .replaceAll("{date}", date)
          .replaceAll("{source}", src)
          .split(/\s+/)
          .filter(Boolean);
        // {url} 按选区来源 pid 现查（与加入日历同规则）；非浏览器划词/OCR 流为空，
        // 模板里整行只有 {url} 的行随之省略
        invoke<string | null>("frontmost_web_url", { pid: sourcePidRef.current })
          .catch(() => null)
          .then((pageUrl) => {
            const url = pageUrl ?? "";
            // 变量语义：{text} 永远是划词原文（逐字替换，不过 markdown）；
            // {result} 仅结果窗建卡时是渲染好的背面 HTML（决策同结果窗，见
            // backHtml），其余语境为空（明示语义，不做静默回落）。
            // 替换值全部走函数形式——$ 开头的序列（$& $$ $` $'）在替换串里有
            // 特殊语义，逐字内容（bash $$ 等）会被静默改写，函数直返保字面
            const fill = (tpl: string) => {
              const t2 = url ? tpl : tpl.split("\n").filter((l) => l.trim() !== "{url}").join("\n");
              return t2
                .replaceAll("{text}", () => source)
                .replaceAll("{result}", () => backHtml)
                .replaceAll("{source}", () => src)
                .replaceAll("{date}", () => date)
                .replaceAll("{time}", () => time)
                .replaceAll("{url}", () => url);
            };
            // 牌组×类型成对路由。优先级：
            //   1. ⌄ 菜单显式指定（子牌组）——本次点击临时指定，最高
            //   2. 用户在设置页显式选了牌组（deck 不是拾趣子牌组）→ 尊重它，
            //      类型用 cfg.modelName，不再按卡型自动分流（否则选了 AIctionary
            //      却被悄悄路由回拾趣子牌组）
            //   3. 未显式选牌组（deck = 某个拾趣子牌组，来自一键配置）→ 按主按钮
            //      默认卡型自动分流（auto = 按划词长短；单词卡/内容卡字段同构，
            //      判错只差排版不丢数据）
            //   4. 自定义笔记类型 → 不成对路由，牌组/类型都用配置值
            const hasWord = cfg.models?.includes(COMPANION_WORD) ?? false;
            const hasContent = cfg.models?.includes(COMPANION_CONTENT) ?? false;
            const companionDeck = COMPANION_ITEMS.some((i) => i.deck === cfg.deck);
            const pair =
              COMPANION_ITEMS.find((i) => i.deck === targetOverride) ??
              (!companionDeck || !isCompanionModel(cfg.modelName)
                ? null
                : hasWord && hasContent
                  ? cfg.defaultCard === "word"
                    ? COMPANION_ITEMS[0]
                    : cfg.defaultCard === "content"
                      ? COMPANION_ITEMS[1]
                      : isShortSelection(source)
                        ? COMPANION_ITEMS[0]
                        : COMPANION_ITEMS[1]
                  : hasWord
                    ? COMPANION_ITEMS[0]
                    : hasContent
                      ? COMPANION_ITEMS[1]
                      : null);
            const deck = pair?.deck ?? cfg.deck;
            const model = pair?.model ?? cfg.modelName;
            // 字段组装：配套类型叠加出厂映射（不落盘），其余字段走智能默认——
            // 第 1 字段 = 选中文本（Anki 以首字段查重，须为唯一标识）、恰好两字段
            // 类型第 2 字段 = 结果窗内容（胶囊直建留空）。字段顺序需实拉
            invoke<string[]>("anki_model_fields", {
              url: cfg.connectUrl,
              model,
            })
              .then((names) => {
                const factory = isCompanionModel(model) ? COMPANION_FIELD_MAP : {};
                const fieldMap: Record<string, string> = {};
                // 智能默认：正面是纯文本（划词原文逐字入卡，不过 markdown，字面
                // * # 会被语法吃掉）；背面直接用上面决策好的 backHtml。
                // 出厂模板走 fill 渲染，不做替换（「模板不校验 HTML」边界）
                names.forEach((name, i) => {
                  const tpl = factory[name];
                  if (tpl !== undefined) {
                    const rendered = fill(tpl);
                    if (rendered.trim() !== "") fieldMap[name] = rendered;
                    return;
                  }
                  if (i === 0) fieldMap[name] = nl2br(source);
                  else if (i === 1 && names.length === 2 && backHtml)
                    fieldMap[name] = backHtml;
                });
                return invoke("anki_add_note", {
                  url: cfg.connectUrl,
                  deck,
                  model,
                  fields: fieldMap,
                  tags,
                }).then(() =>
                  // toast 传卡型产品名（单词卡/内容卡），不暴露 Anki 内部牌组路径；
                  // 自定义类型退回牌组名
                  toast(t("floating.ankiSaved", { card: pair?.label ?? deck })),
                );
              })
              // 字段实拉失败也在此 toast，不吞：Anki 不可达时若吞掉继续 addNote，
              // 会在同一失败上重复烧一轮请求（无响应时各烧满超时），错误提示
              // 晚一倍。Rust 侧错误已按界面语言本地化（不可达/重复卡/其他），直接展示
              .catch((e) => toast(String(e) || t("anki.testFail"), "err"));
          });
        return;
      }
      return;
    }

    // 翻译服务路由：显式指定（chips）或默认服务；注册表命中的机器翻译服务直达，
    // "ai" 落空 → 走下方通用模型流式
    if (id === "translate") {
      const svc = serviceOverride ?? defaultTranslate?.id;
      if (!svc) {
        flash(id, t("floating.translateMissing"));
        return;
      }
      // 使用时兜底提醒（唯一一层校验）：启用了但没配密钥的服务，触发时
      // 告知用户去哪配置——文案与判据同 shared/translate.ts，不区分平台
      if (translateCfg) {
        const missing = translateMissingReason(translateCfg, providers, defaultProviderId, svc);
        if (missing) {
          toast(missing, "err");
          return;
        }
      }
      const entry = translateService(svc);
      if (entry && entry.auth !== "ai" && entry.rustCmd) {
        const trimmed = source.trim();
        const cacheKey = `${id}:${svc}:${trimmed}`;
        const cachedOut = cacheGet(cacheKey);
        if (cachedOut !== null && (phase.kind === "ocr" || sourceOverride !== undefined)) {
          // 缓存命中：跳过请求直接展示
          setPhase((p) =>
            p.kind === "ocr"
              ? { ...p, actionId: id, output: cachedOut, streaming: false, error: null, plain: true }
              : p,
          );
          return;
        }
        const runId = ++runIdRef.current;
        streamingRef.current = true;
        if (phase.kind === "ocr" || sourceOverride !== undefined) {
          // 函数式更新：紧随 pending 消费的 auto-run 不会读到旧 phase
          setPhase((p) =>
            p.kind === "ocr" ? { ...p, actionId: id, output: "", streaming: true, error: null } : p,
          );
        } else {
          // 划词导流：当场解析默认服务随 pending 传递
          //（结果窗口的设置可能尚未加载完，不能依赖它自行解析默认值）
          invoke("push_selection_result", {
            text: source,
            actionId: id,
            service: svc,
            pid: sourcePidRef.current,
            sourceApp: sourceAppRef.current,
          }).catch(() => undefined);
          invoke("hide_floating_bar").catch(() => undefined);
          setPhase({ kind: "bar" });
          return;
        }
        // 目标语言跟随界面语言（与 AI 翻译提示词同规则）：原文已是界面语言时
        // 在中英之间取另一种。各厂商语言码差异（EN/ZH/zh-CN…）由注册表映射
        const uiLang = getLocale() === "en" ? "en" : "zh";
        const textZh = /[一-鿿]/.test(trimmed);
        const to = entry.langOf!(textZh === (uiLang === "zh") ? (uiLang === "zh" ? "en" : "zh") : uiLang);
        invoke<string>(entry.rustCmd, { text: trimmed, to })
          .then((out) => {
            if (runIdRef.current !== runId) return;
            streamingRef.current = false;
            cachePut(cacheKey, out);
            setPhase((p) =>
              p.kind === "ocr" ? { ...p, output: out, streaming: false, plain: true } : p,
            );
          })
          .catch((e) => {
            if (runIdRef.current !== runId) return;
            streamingRef.current = false;
            setPhase((p) =>
              p.kind === "ocr"
                ? { ...p, streaming: false, error: String(e) }
                : p,
            );
          });
        return;
      }
    }

    const runId = ++runIdRef.current;
    if (action.kind !== "ai") return;
    const system = actionPrompt(action, liveRef.current.prompts);
    // 自定义动作新建后 prompt 还是空的：直接拒，别把空 system 发出去
    if (!system.trim()) {
      flash(id, t("common.promptNotSet"));
      return;
    }
    // 生效提示词进缓存 key：改了 prompt 的同一选区不再命中旧结果
    const cacheKey = `${id}:${serviceOverride ?? ""}:${system}:${source}`;
    const cached = cacheGet(cacheKey);
    if (cached !== null && (phase.kind === "ocr" || sourceOverride !== undefined)) {
      // 缓存命中：跳过请求直接展示（plain 显式清 false——上一轮机器翻译
      // 可能残留 true，AI 动作的 markdown 输出不能按纯文本渲染）
      setPhase((p) =>
        p.kind === "ocr"
          ? { ...p, actionId: id, output: cached, streaming: false, error: null, plain: false }
          : p,
      );
      return;
    }
    streamingRef.current = true;
    // 结果窗口（识图/划词导流共用）：结果直接渲染在面板内，动作可反复切换。
    // 函数式更新：紧随 pending 消费的 auto-run 不会读到旧 phase
    if (phase.kind === "ocr" || sourceOverride !== undefined) {
      setPhase((p) =>
        p.kind === "ocr"
          ? { ...p, actionId: id, output: "", streaming: true, error: null, plain: false }
          : p,
      );
    } else {
      // 划词 AI 结果导流到独立结果窗口（默认钉住，胶囊下方弹出）。
      // 翻译动作把当场解析的服务一并传递（ai 或 baidu/deepl），保证与默认配置一致
      const pushedSvc =
        id === "translate" ? (serviceOverride ?? defaultTranslate?.id ?? null) : (serviceOverride ?? null);
      invoke("push_selection_result", {
        text: source,
        actionId: id,
        service: pushedSvc,
        pid: sourcePidRef.current,
        sourceApp: sourceAppRef.current,
      }).catch(() => undefined);
      invoke("hide_floating_bar").catch(() => undefined);
      setPhase({ kind: "bar" });
      return;
    }

    // 流式渲染节流：chunk 累积进 full，60ms 合帧批量刷新（长文流式不再逐字重渲染）
    let full = "";
    let deltaTimer: number | undefined;
    const flushDelta = () => {
      if (deltaTimer) {
        window.clearTimeout(deltaTimer);
        deltaTimer = undefined;
      }
      if (runIdRef.current !== runId) return;
      setPhase((p) => (p.kind === "ocr" ? { ...p, output: full } : p));
    };

    aiChat([{ role: "system", content: system }, { role: "user", content: source }], null, {
      onDelta: (chunk) => {
        if (runIdRef.current !== runId) return;
        full += chunk;
        if (deltaTimer === undefined) {
          deltaTimer = window.setTimeout(flushDelta, 60);
        }
      },
      onDone: () => {
        if (runIdRef.current !== runId) return;
        if (deltaTimer) {
          window.clearTimeout(deltaTimer);
          deltaTimer = undefined;
        }
        streamingRef.current = false;
        setPhase((p) => (p.kind === "ocr" ? { ...p, output: full, streaming: false } : p));
        cachePut(cacheKey, full);
      },
      onError: (message) => {
        if (runIdRef.current !== runId) return;
        if (deltaTimer) {
          window.clearTimeout(deltaTimer);
          deltaTimer = undefined;
        }
        streamingRef.current = false;
        setPhase((p) =>
          p.kind === "ocr" ? { ...p, output: full, streaming: false, error: message } : p,
        );
      },
    });
  };

  // ---- 视觉分流执行（识图 pending vision 标志）：动作直接看图驱动模型 ----
  // 由 useCaptureSession（监听闭包路径，显式传 imagePath/run）与 runAction
  // 视觉分支（按钮路径，读当前 phase）调入；全程函数式 setPhase，无渲染期
  // 闭包依赖。data URL 按 imagePath 缓存：同一张图重复执行（切换动作/重试）
  // 免重编码；容量上限内超出即清（识图会话粒度即可）。
  // 流前失败（取图失败 / HTTP 4xx/5xx / 模型拒收图片）回退本地识别命令
  // （ocr_recognize_local 自带 macOS 自愈重截）；流中失败不回退（内容已部分
  // 输出），与现有流中断同口径。actionId null = 识图取字：流式输出写识别
  // 原文区 phase.text；有动作：写 phase.output（与文本动作同渲染路径）
  const visionDataCacheRef = useRef<Map<string, string>>(new Map());

  const ocrLocalThenRun = (
    imagePath: string,
    thenId?: string,
    thenService?: string,
  ) => {
    const runId = ++runIdRef.current;
    streamingRef.current = true;
    setPhase((p) => (p.kind === "ocr" ? { ...p, streaming: true, error: null } : p));
    invoke<OcrLocalResult>("ocr_recognize_local", { path: imagePath })
      .then((r) => {
        if (runIdRef.current !== runId) return;
        streamingRef.current = false;
        // 自愈重截成功：原图已删，data URL 缓存作废，预览/引用切到新图
        if (r.image) visionDataCacheRef.current.delete(imagePath);
        setPhase((p) =>
          p.kind === "ocr"
            ? {
                ...p,
                text: r.text,
                barcodes: r.barcodes ?? [],
                vision: false,
                imagePath: r.image ?? p.imagePath,
                streaming: false,
                actionId: null,
                output: "",
                error: null,
              }
            : p,
        );
        if (thenId) runAction(thenId, thenService, r.text);
      })
      .catch((e) => {
        if (runIdRef.current !== runId) return;
        streamingRef.current = false;
        invoke("ui_debug_log", { msg: `[vision] 本地识别回退失败: ${String(e)}` }).catch(
          () => undefined,
        );
        // 「未识别到文字」换成说清下一步的话术：原因串本身像一句识别结果，
        // 摆在原文区会被读成图里的内容。其余错误原样展示
        const msg = String(e);
        setPhase((p) =>
          p.kind === "ocr"
            ? {
                ...p,
                streaming: false,
                error: visionSaysNoText(msg) ? t("floating.ocrNoText") : msg,
                vision: false,
              }
            : p,
        );
      });
  };

  const runVision = (
    imagePath: string | null | undefined,
    actionId?: string | null,
    serviceOverride?: string,
  ) => {
    // imagePath 显式传（监听闭包路径）否则回落读 phase（按钮触发路径）
    const imgPath =
      imagePath ?? (phase.kind === "ocr" ? phase.imagePath : null) ?? null;
    if (!imgPath) return;
    const id = actionId ?? null;
    const isExtract = id === null;
    const action = id ? liveRef.current.registry.find((a) => a.id === id) : undefined;
    if (id && !action) return;
    // 识图翻译开关开即一律模型看图翻译：与默认翻译服务无关（即便默认项是
    // 百度/DeepL 这类机器翻译，识图入口也不再转本地识别，开关的语义就是
    // 该能力由模型处理）。翻译服务配置只在纯文本翻译路径生效
    // 提取提示词内置（识图取字与产品行为强绑定，无设置页条目）；翻译/解释/
    // 总结走既有提示词覆盖机制（所见即所发），图片即用户消息
    const system = action
      ? actionPrompt(action, liveRef.current.prompts)
      : visionOcrPrompt();
    if (!system.trim()) return;
    // 先递增 runId 失效可能在途的旧流，再查缓存（与 runAction 同口径：
    // 缓存命中时旧流的 delta/done/error 全部被 runId 守卫拦住）
    const runId = ++runIdRef.current;
    streamingRef.current = false;
    const cacheKey = `vision:${id ?? ""}:${serviceOverride ?? ""}:${imgPath}`;
    const cached = cacheGet(cacheKey);
    if (cached !== null) {
      // 缓存存的是模型完整输出（动作路径含两段式标记），命中后按流结束
      // 语义拆分回填；取字经同一拆分兜底，洗掉模型未守单段协议时的标记
      const sp = visionSplit(cached, true);
      setPhase((p) =>
        p.kind === "ocr"
          ? isExtract
            ? { ...p, text: sp.source || sp.result, streaming: false, error: null }
            : {
                ...p,
                text: sp.source,
                output: sp.result,
                streaming: false,
                error: null,
                plain: false,
              }
          : p,
      );
      return;
    }
    streamingRef.current = true;
    setPhase((p) =>
      p.kind === "ocr"
        ? isExtract
          ? { ...p, streaming: true, error: null }
          : { ...p, actionId: id, output: "", streaming: true, error: null, plain: false }
        : p,
    );
    invoke("ui_debug_log", {
      msg: `[vision] 看图执行: action=${id ?? "ocr提取"}`,
    }).catch(() => undefined);
    let gotDelta = false;
    let full = "";
    let deltaTimer: number | undefined;
    const fallback = () => ocrLocalThenRun(imgPath, id ?? undefined, serviceOverride);
    const flushDelta = () => {
      if (deltaTimer) {
        window.clearTimeout(deltaTimer);
        deltaTimer = undefined;
      }
      if (runIdRef.current !== runId) return;
      // 取字路径的流式片段可能是「未识别到文字」的开头：先不渲染，等流结束
      // 定性（是报告就转本机识别，不是再照常显示），否则这几个字会闪现一下
      if (isExtract && visionMightSayNoText(full)) return;
      setPhase((p) => {
        if (p.kind !== "ocr") return p;
        // 取字：单段纯文本，同一拆分兜底（洗掉模型未守协议时输出的标记）
        if (isExtract) {
          const sp = visionSplit(full);
          return { ...p, text: sp.source || sp.result };
        }
        // 两段式输出：流中原文实时回填原文区（提取进度可见），结果标记
        // 出现后结果区接力流式（拆分见 visionSplit）
        const sp = visionSplit(full);
        return { ...p, text: sp.source, output: sp.result };
      });
    };
    invoke<string>("ocr_image_data_url", { path: imgPath })
      .then((dataUrl) => {
        if (runIdRef.current !== runId) return;
        if (visionDataCacheRef.current.size > 8) visionDataCacheRef.current.clear();
        visionDataCacheRef.current.set(imgPath, dataUrl);
        aiChat(
          [
            { role: "system", content: system },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  // 取字只要原文，单段指令；动作才要求两段式标记协议
                  text: isExtract ? visionOcrUserText() : visionUserText(),
                },
                { type: "image_url", image_url: { url: dataUrl } },
              ],
            },
          ],
          null,
          {
            onDelta: (chunk) => {
              if (runIdRef.current !== runId) return;
              gotDelta = true;
              full += chunk;
              // 流式渲染节流：与文本动作同口径（60ms 合帧批量刷新）
              if (deltaTimer === undefined) {
                deltaTimer = window.setTimeout(flushDelta, 60);
              }
            },
            onDone: () => {
              if (runIdRef.current !== runId) return;
              if (deltaTimer) {
                window.clearTimeout(deltaTimer);
                deltaTimer = undefined;
              }
              streamingRef.current = false;
              // 模型报告「没有文字」不是识别结果：转本机识别。模型看走眼而
              // 本机认得出字时照样出结果；本机也没有时，错误文案与自愈重截
              // 都由回退命令给出（与不经模型的识图路径同一套提示）。这句话
              // 不进缓存：存了的话重试会命中缓存，又原样吐回这五个字
              if (visionSaysNoText(full)) {
                invoke("ui_debug_log", {
                  msg: `[vision] 模型报告无文字，转本机识别: action=${id ?? "ocr提取"}`,
                }).catch(() => undefined);
                fallback();
                return;
              }
              cachePut(cacheKey, full);
              // done=true：无结果标记时全文按结果容错，见 visionSplit；取字经
              // 同一拆分兜底（守协议时纯文本走 result 段，异常标记走 source 段）
              // 修正模型的表格分隔线（列数偶尔与表头不齐，不齐则整段不被视为
              // 表格，复制/存 Obsidian 都拿不到表格）
              const sp = visionSplit(full, true);
              sp.source = normalizeMarkdownTables(sp.source);
              sp.result = normalizeMarkdownTables(sp.result);
              setPhase((p) =>
                p.kind === "ocr"
                  ? isExtract
                    ? { ...p, text: sp.source || sp.result, streaming: false }
                    : {
                        ...p,
                        text: sp.source,
                        output: sp.result,
                        streaming: false,
                      }
                  : p,
              );
            },
            onError: (message) => {
              if (runIdRef.current !== runId) return;
              if (deltaTimer) {
                window.clearTimeout(deltaTimer);
                deltaTimer = undefined;
              }
              if (!gotDelta) {
                // 流前失败：模型不可用 / 拒收图片 → 回退本地识别管线
                invoke("ui_debug_log", {
                  msg: `[vision] 流前失败，回退本地识别: ${message}`,
                }).catch(() => undefined);
                fallback();
                return;
              }
              streamingRef.current = false;
              setPhase((p) =>
                p.kind === "ocr" ? { ...p, streaming: false, error: message } : p,
              );
            },
          },
        );
      })
      .catch(() => {
        if (runIdRef.current !== runId) return;
        fallback();
      });
  };

  // ---- Windows 分离卡（一卡一窗）浮层数据同步：拆至 ./usePopsSync.ts ----
  // entryHasMenu 同时供 macOS 面板渲染（行 ⌄ 有无）复用；pickRef 由 hook 组装的
  // 处理器每次渲染刷新（监听只注册一次，经 ref 读最新渲染）
  const pickRef = useRef<(p: { kind: string; key: string; rowY: number | null }) => void>(
    () => undefined,
  );
  const { entryHasMenu, buildPickHandler } = usePopsSync({
    menu,
    setMenu,
    menuStateRef,
    dwellRef,
    restEntries,
    enabledTranslates,
    enabledEngines,
    usedTranslate,
    usedEngine,
    defaultTranslateId: defaultTranslate?.id,
    defaultEngineName: defaultEngine?.name,
    obsidianVaultConfigured: Boolean(obsidianCfg?.vaultPath),
    // ⌄ 菜单 = 子牌组选择（单词卡/内容卡）：配套就绪（缓存里两型齐全）才出现
    ankiTypes:
      COMPANION_ITEMS.every((i) => ankiCfg?.models?.includes(i.model)) === true
        ? COMPANION_ITEMS.map((i) => ({ key: i.deck, label: i.label }))
        : [],
    runAction,
    openEngine,
    setUsedTranslate,
    setUsedEngine,
  });
  pickRef.current = buildPickHandler();

  // ---- 划词会话生命周期：拆至 ./useCaptureSession.ts（captured 分诊树 +
  // dismiss 规则；resetGhostStates 来自 useSynHover，新划词时复位 hover 残留）。
  // 须在 runAction / showExtractPanel 声明之后调用（监听闭包经 opts 捕获它们）----
  useCaptureSession({
    menu,
    setMenu,
    dwellRef,
    hoverLeftAtRef,
    synHoverRef,
    setHoverSuppress,
    screenRef,
    actionsRef,
    barLiveRef,
    runIdRef,
    streamingRef,
    ocrReadyRef,
    ocrPinnedRef,
    capturedAtRef,
    sourceAppRef,
    sourcePidRef,
    setText,
    setPending,
    setPhase,
    setOcrPinnedState,
    setUsedTranslate,
    setUsedEngine,
    runAction,
    runVision,
    showExtractPanel,
    resetGhostStates,
    snipRef,
  });

  const backToBar = () => {
    runIdRef.current++;
    streamingRef.current = false;
    setPhase({ kind: "bar" });
  };

  // ---- 拖拽：拆至 ./useCapsuleDrag.ts（逻辑零改动；dragActiveRef /
  // suppressClickRef 声明在组件 ref 区，与面板拖拽共用）----
  const { onStageMouseDown, onStageMouseMove, onStageMouseUp, guarded } = useCapsuleDrag({
    menu,
    setMenu,
    switchMenu,
    dwellRef,
    winPosRef,
    screenRef,
    suppressClickRef,
    dragActiveRef,
  });

  // 动作行槽位渲染：真实行与溢出测算行共用同一构型（测算行 interactive=false，
  // 不挂交互、不参与 hover 定位，仅用于逐项量宽——宽度与真实槽位一致）
  const renderRowSlot = (a: (typeof rowActions)[number], interactive: boolean) => {
    const active = phase.kind === "ocr" ? phase.actionId : null;
    return (
      <span key={a.id} className="action-slot">
      <button
        type="button"
        className={`action sm ${active === a.id ? "active" : ""} ${
          a.id === "speak" && barSpeaking ? "speaking" : ""
        }`}
        onClick={
          interactive
            ? guarded(() => {
                setMenu(null); // 切换/执行动作即收起已展开的子菜单（选择器只属于当前动作）
                if (a.id === "translate") setUsedTranslate(null);
                if (a.id === "search") setUsedEngine(null);
                runAction(a.id);
              })
            : undefined
        }
      >
        <span className="ic">{iconOf(a.id, a.icon)}</span>
        <span>{actionLabel(a)}</span>
      </button>
      {(a.id === "translate" || a.id === "search" || a.id === "obsidian" || a.id === "anki") &&
        (a.id === "translate"
          ? enabledTranslates.length > 1
          : a.id === "obsidian"
            ? true
            : a.id === "anki"
              ? (ankiCfg?.models?.includes(COMPANION_WORD) &&
                  ankiCfg?.models?.includes(COMPANION_CONTENT)) === true
              : enabledEngines.length > 1) && (
        <button
          type="button"
          className="chev"
          data-trig={interactive ? a.id : undefined}
          aria-label={
            a.id === "translate"
              ? t("floating.ariaMoreTranslate")
              : a.id === "obsidian"
                ? t("floating.ariaTargets")
                : t("floating.ariaMoreSearch")
          }
          onClick={
            interactive
              ? guarded(() =>
                  switchMenu(
                    menu === a.id ? null : (a.id as "search" | "translate" | "obsidian" | "anki"),
                  ),
                )
              : undefined
          }
        >
          <ChevronDown
            size={13}
            strokeWidth={2}
            className={`chev-svg ${interactive && menu === a.id ? "open" : ""}`}
          />
        </button>
      )}
      </span>
    );
  };

  return (
    <div
      className={`stage ${hoverSuppress ? "suppress-hover" : ""}`}
      onMouseDown={onStageMouseDown}
      onMouseMove={onStageMouseMove}
      onMouseUp={onStageMouseUp}
    >
      {/* 划词胶囊条：仅主浮动窗口渲染（OCR 独立窗口只显示识别面板） */}
      {!IS_OCR && (
      <div className="bar" role="toolbar" ref={barRef}>
        {/* 动态上下文按钮置顶：检测到实体才出现，附加层不占常驻名额 */}
        {ctxEntry && (
          <span className="action-slot">
            <button
              className="action"
              onClick={guarded(() => {
                setMenu(null);
                ctxEntry.onClick();
              })}
            >
              <span className="ic">{iconOf(ctxEntry.id)}</span>
              <span>{flashId === ctxEntry.id ? flashMsg : ctxEntry.label}</span>
            </button>
          </span>
        )}
        {topEntries.map((e) => (
          <span key={e.id} className="action-slot">
            <button
              className="action"
              onClick={guarded(() => {
                setMenu(null); // 执行动作即收起展开中的浮层
                e.onClick();
              })}
            >
              <span className="ic">{iconOf(e.id, e.icon)}</span>
              <span>{flashId === e.id ? flashMsg : e.label}</span>
            </button>
            {((e.id === "search" && enabledEngines.length > 1) ||
              (e.id === "translate" && enabledTranslates.length > 1 && !snipMode) ||
              (e.id === "obsidian" && e.hasMenu) ||
              (e.id === "anki" && e.hasMenu)) && (
                <button
                  className="chev"
                  data-trig={`chev:${e.id}`}
                  aria-label={e.id === "search" ? t("floating.ariaMoreSearch") : e.id === "translate" ? t("floating.ariaMoreTranslate") : t("floating.ariaTargets")}
                  onClick={guarded(() =>
                    setMenu((m) =>
                      m === `chev:${e.id}`
                        ? null
                        : (`chev:${e.id}` as "chev:translate" | "chev:search" | "chev:obsidian" | "chev:anki"),
                    ),
                  )}
                >
                  <ChevronDown
                    size={13}
                    strokeWidth={2}
                    className={`chev-svg ${menu === `chev:${e.id}` ? "open" : ""}`}
                  />
                </button>
              )}
          </span>
        ))}
        {restEntries.length > 0 && (
          <span className="action-slot">
            <button
              className={`action more ${menu === "overflow" || menu?.startsWith("pmenu:") ? "open" : ""}`}
              data-trig="overflow"
              aria-label={t("floating.ariaMoreActions", { n: restEntries.length })}
              onClick={guarded(() =>
                setMenu((m) => (m === "overflow" || m?.startsWith("pmenu:") ? null : "overflow")),
              )}
            >
              <ChevronDown
                size={13}
                strokeWidth={2}
                className={`chev-svg ${
                  menu === "overflow" || menu?.startsWith("pmenu:") ? "open" : ""
                }`}
              />
              <b>{restEntries.length}</b>
            </button>
          </span>
        )}
      </div>
      )}

      {/* 收纳面板：单行平铺、宽度随内容（分离卡，覆盖在正文上，胶囊不动）。
          项主体点击 = 默认服务执行；⌄ 才弹换渠道/引擎的浮出菜单。
          Windows 分离卡：收纳面板渲染在独立窗口（floating-panel），不在此渲染 */}
      {!IS_OCR && !POPS_EXTERNAL && (menu === "overflow" || menu?.startsWith("pmenu:")) && (
        <div className="pop overflow" ref={overflowRef}>
          {restEntries.map((e) => {
            const hasMenu = entryHasMenu(e.id);
            return (
              <span key={e.id} className="pitem">
                <button
                  className="action"
                  onClick={guarded(() => {
                    setMenu(null);
                    e.onClick();
                  })}
                >
                  <span className="ic">{iconOf(e.id, e.icon)}</span>
                  <span>{flashId === e.id ? flashMsg : e.label}</span>
                </button>
                {hasMenu && (
                    <button
                      className={`pchev ${menu === `pmenu:${e.id}` ? "open" : ""}`}
                      data-trig={`pmenu:${e.id}`}
                      aria-label={e.id === "translate" ? t("floating.ariaMoreTranslate") : e.id === "obsidian" ? t("floating.ariaTargets") : t("floating.ariaMoreSearch")}
                      onClick={guarded(() =>
                      setMenu((m) =>
                        // 二级收起 = 回到父级（面板保持展开），置 null 会把收纳面板一起收掉
                        m === `pmenu:${e.id}` ? "overflow" : (`pmenu:${e.id}` as "pmenu:translate" | "pmenu:search" | "pmenu:obsidian"),
                      ),
                    )}
                  >
                    {/* 行侧子菜单方向示能（§B.2.4）：› 指向实际弹出方向，
                        贴屏幕右缘翻左弹时由布局 effect 置 data-flip 旋转成 ‹ */}
                    <ChevronRight size={13} strokeWidth={2} />
                  </button>
                )}
              </span>
            );
          })}
        </div>
      )}

      {/* 窄单列浮出菜单：胶囊动作 ⌄ 与收纳面板项 ⌄ 共用同一形式（全局统一）——
          行侧级联与 ⌄ 下开同一形态，弹向按屏幕空间自动翻转。
          Windows 分离卡：渲染在独立窗口（floating-menu），不在此渲染 */}
      {!IS_OCR && !POPS_EXTERNAL && !!menu && menu !== "overflow" && menu !== "search" && menu !== "translate" && (
        (() => {
          const kind = menu.split(":")[1] as "translate" | "search" | "obsidian" | "anki";
          // 存入 Obsidian 的目标菜单：主按钮 = 存笔记。
          // 项名只写目标名词——菜单挂在「存入 Obsidian」的 ⌄ 下，"存入"动词不必逐行重复。
          // Anki 的 ⌄ 是类型菜单：项名 = 配套类型，点哪建哪（主钮 = 按划词长短自动路由）
          const items =
            kind === "obsidian"
              ? [
                  { key: "note", label: t("floating.targetNote") },
                  { key: "task", label: t("floating.targetTask") },
                  { key: "card", label: t("floating.targetCard") },
                ]
              : kind === "anki"
                ? COMPANION_ITEMS.map((i) => ({ key: i.deck, label: i.label }))
                : kind === "translate"
                  ? enabledTranslates.map((s) => ({ key: s.id, label: t(s.label) }))
                  : enabledEngines.map((en) => ({ key: en.name, label: engineDisplayName(en.name) }));
          // 不标记默认项（2026-10-25 用户定稿）：二级菜单是「选一个执行」的
          // 平面列表，默认服务已由胶囊上的服务名表达，菜单内再高亮一条是噪音
          return (
            <div className="pop menu" ref={menuPopRef}>
              {items.map((it) => (
                <button
                  key={it.key}
                  className="mitem"
                  onClick={guarded(() => {
                    setMenu(null);
                    if (kind === "obsidian") {
                      runAction("obsidian", undefined, undefined, it.key);
                    } else if (kind === "anki") {
                      runAction("anki", undefined, undefined, it.key);
                    } else if (kind === "translate") {
                      runAction("translate", it.key);
                    } else {
                      const en = enabledEngines.find((x) => x.name === it.key);
                      if (en) openEngine(en);
                    }
                  })}
                >
                  <span>{it.label}</span>
                </button>
              ))}
            </div>
          );
        })()
      )}

      {phase.kind === "extract" && (
        <div
          className="panel"
          onMouseDown={IS_OCR ? onOcrPanelDown : undefined}
        >
          <header className="panel-head">
            <span className="panel-title">
              <span className="ic">
                <ScanSearch size={14} strokeWidth={1.75} />
              </span>
              {/* phase.label 仅为兼容保留，展示走 t() 取词（语言切换随渲染刷新） */}
              {t("floating.extractTitle")}
              {phase.aiPending && <span className="dot" />}
            </span>
            <span className="panel-tools">
              <button
                className="tool"
                onClick={guarded(() => {
                  const all = EXTRACT_GROUPS.flatMap((g) => phase.groups[g.id]);
                  navigator.clipboard.writeText(all.join("\n")).catch(() => undefined);
                  setCopiedAll(true);
                  if (copiedAllTimerRef.current) window.clearTimeout(copiedAllTimerRef.current);
                  copiedAllTimerRef.current = window.setTimeout(() => setCopiedAll(false), 1200);
                })}
                aria-label={t("floating.ariaCopyAll")}
              >
                {copiedAll ? CheckIcon : CopyIcon}
              </button>
              <button
                className="tool"
                onClick={guarded(() => (IS_OCR ? closeResultWindow() : backToBar()))}
                aria-label={t("floating.ariaClose")}
              >
                {CloseIcon}
              </button>
            </span>
          </header>
          <div className="panel-body extract-list">
            {EXTRACT_GROUPS.filter((g) => phase.groups[g.id].length > 0).map((g) => (
              <div key={g.id}>
                <div className="extract-group">
                  {/* AI 事件并入「日期」组共用组头（用户反馈 2026-10-24：「事件」是
                      日历 App 行话、独占唯一组时又像面板主标题——行内容自明 +
                      行尾「加入日历」按钮已足够可懂，组头保持与其他组同级的提示） */}
                  {t(g.label)}
                  {/* 计数徽标：一眼知道该组提取了几条，不必逐行数 */}
                  <span className="extract-count">{phase.groups[g.id].length}</span>
                </div>
                {phase.groups[g.id].map((item, i) => {
                  const qr = g.id === "qr" ? qrView(item) : null;
                  // 局部常量收窄：闭包里 TS 不会跟随对象属性的判空
                  const qrUrl = qr?.url ?? null;
                  const qrPwd = qr?.wifiPassword ?? null;
                  return (
                  <div className="extract-item" key={`${item}-${i}`}>
                    <span className="extract-text">
                      {g.id === "link" ? renderUrl(item) : (qr?.display ?? item)}
                    </span>
                    <span className="extract-acts">
                      {g.id === "link" && (
                        <button
                          onClick={guarded(() =>
                            invoke("open_url", { url: item }).catch(() => undefined),
                          )}
                        >
                          {t("floating.actOpen")}
                        </button>
                      )}
                      {qrUrl && (
                        <button
                          onClick={guarded(() =>
                            invoke("open_url", { url: qrUrl }).catch(() => undefined),
                          )}
                        >
                          {t("floating.actOpen")}
                        </button>
                      )}
                      {qrPwd && (
                        <button
                          onClick={guarded(() => {
                            navigator.clipboard.writeText(qrPwd).catch(() => undefined);
                            setCopiedItem(item);
                            if (copiedItemTimerRef.current)
                              window.clearTimeout(copiedItemTimerRef.current);
                            copiedItemTimerRef.current = window.setTimeout(
                              () => setCopiedItem(null),
                              1200,
                            );
                          })}
                        >
                          {t("floating.qrCopyPwd")}
                        </button>
                      )}
                      {g.id === "email" && (
                        <button
                          onClick={guarded(() =>
                            invoke("open_url", { url: `mailto:${item}` }).catch(() => undefined),
                          )}
                        >
                          {t("floating.actMail")}
                        </button>
                      )}
                      {g.id === "date" && (
                        <button
                          onClick={guarded(() => {
                            if (!phase.text) return;
                            // AI 语义事件：结构化数据直接写日历；确定性命中：按标签重检测
                            const ev = phase.events?.[i];
                            if (ev) {
                              openEventInCalendar(ev, phase.text, (ok) => {
                                toast(t(ok ? "floating.calendarOpened" : "floating.openFailed"));
                              }, phase.sourceUrl);
                            } else {
                              detectAndOpenCalendar(phase.text, item, (ok) => {
                                toast(t(ok ? "floating.calendarOpened" : "floating.openFailed"));
                              }, phase.sourceUrl);
                            }
                          })}
                        >
                          {t("floating.actCalendar")}
                        </button>
                      )}
                      {g.id === "addr" && (
                        <button
                          onClick={guarded(() =>
                            invoke("open_url", {
                              url: `maps://?q=${encodeURIComponent(item)}`,
                            }).catch(() => undefined),
                          )}
                        >
                          {t("floating.actMap")}
                        </button>
                      )}
                      {g.id === "path" && (
                        <button
                          onClick={guarded(() =>
                            // 面板是清单，用户会连着点几条：不自动收起，只把回执发给全局
                            // toast——flash 只渲染在胶囊动作行的文字上，面板里调用等于无提示
                            invoke<PathOutcome>("open_local_path", { path: item })
                              .then((r) => toast(t(PATH_OUTCOME_KEYS[r])))
                              .catch(() => toast(t("path.failed"))),
                          )}
                        >
                          {t("floating.actPath")}
                        </button>
                      )}
                      <button
                        onClick={guarded(() => {
                          navigator.clipboard.writeText(item).catch(() => undefined);
                          setCopiedItem(item);
                          if (copiedItemTimerRef.current)
                            window.clearTimeout(copiedItemTimerRef.current);
                          copiedItemTimerRef.current = window.setTimeout(
                            () => setCopiedItem(null),
                            1200,
                          );
                        })}
                      >
                        {copiedItem === item ? t("floating.copied") : t("floating.copy")}
                      </button>
                    </span>
                  </div>
                  );
                })}
              </div>
            ))}
            {/* AI 语义提取进行中：确定性组已先出，日期/地点等 AI 定夺后补齐 */}
            {phase.aiPending && <div className="extract-loading">{t("floating.extractLoading")}</div>}
          </div>
          {IS_OCR && (
            <>
              <div className="resize-handle" onMouseDown={startResultResize} />
              <div className="resize-handle-v" onMouseDown={startResultResizeV} />
            </>
          )}
        </div>
      )}

      {phase.kind === "ocr" && (
        <div
          className="panel"
          ref={ocrPanelRef}
          onMouseDown={IS_OCR ? onOcrPanelDown : undefined}
        >
          <header className={`panel-head ${IS_OCR ? "grab" : ""}`}>
            <span className="panel-title">
              <span className="ic">
                {phase.fromOcr && !phase.actionId ? (
                  <ScanSearch size={14} strokeWidth={1.75} />
                ) : (
                  iconOf(phase.actionId ?? "", byId(phase.actionId ?? "")?.icon)
                )}
              </span>
              {/* 识图流：一步式动作（快捷键识图翻译/解释/总结）标题跟随动作；
                  纯取字（无自动动作）才是「识图取字」。用户在动作条切换动作后
                  actionId 随之变化，标题跟随当前内容 */}
              {phase.fromOcr
                ? phase.actionId
                  ? t("floating.ocrResultTitle", {
                      action: byId(phase.actionId)
                        ? actionLabel(byId(phase.actionId)!)
                        : t("floating.ocrResultFallback"),
                    })
                  : t("floating.ocrTextTitle")
                : (phase.actionId && byId(phase.actionId)
                    ? actionLabel(byId(phase.actionId)!)
                    : t("floating.ocrResultFallback"))}
              {(phase.streaming || doneFlash) && (
                <span className={`dot ${doneFlash ? "done" : ""}`} />
              )}
            </span>
            <span className="panel-tools">
              {IS_OCR && phase.fromOcr && (
                <button
                  className={`tool ${pinErr ? "err" : ""}`}
                    onClick={guarded(() => {
                      setPinErr(null);
                      invoke("pin_from_ocr").then(
                        () => {
                          setPinOk(true);
                          if (pinOkTimerRef.current) window.clearTimeout(pinOkTimerRef.current);
                          pinOkTimerRef.current = window.setTimeout(() => setPinOk(false), 1200);
                        },
                        (e) => setPinErr(String(e)),
                      );
                    })}
                    aria-label={t("floating.ariaPinImage")}
                  >
                  {pinOk ? CheckIcon : <ImagePlus size={13} strokeWidth={1.75} />}
                </button>
              )}
              {IS_OCR && (
                <button
                  className={`tool ${ocrPinned ? "active" : ""}`}
                    onClick={guarded(() => {
                      const next = !ocrPinnedRef.current;
                      setOcrPinnedState(next);
                      invoke("set_ocr_pinned", { pinned: next }).catch(() => undefined);
                    })}
                    aria-label={t("floating.ariaPinPanel")}
                  >
                  {ocrPinned ? <PinOff size={13} strokeWidth={1.75} /> : <Pin size={13} strokeWidth={1.75} />}
                </button>
              )}
              {/* 朗读当前可见内容（译文/解释/总结都适用；搜索会跳浏览器，不在此列）。
                  lang 传 auto：结果可能是中文也可能是英文，由后端按汉字占比判定。
                  流式输出中禁用：此刻读的是半截句子，用户会听到「读到一半就停」。
                  只在音色包已安装时显示：不需要朗读的用户卸载后不该看到无用图标 */}
              {ttsReady && (
                <button
                  className={`tool ${speaking ? "speaking" : ""}`}
                  disabled={
                    (!phase.output && !phase.text) || phase.actionId === "search" || phase.streaming
                  }
                  onClick={guarded(() => {
                    if (speaking) {
                      setSpeaking(false);
                      invoke("tts_stop").catch(() => undefined);
                      return;
                    }
                    const raw = phase.output
                      ? phase.actionId === "translate"
                        ? splitTranslate(phase.output).main
                        : phase.output
                      : phase.text;
                    const speech = plainForSpeech(raw);
                    if (!speech) return;
                    setSpeaking(true);
                    invoke("tts_speak", { text: speech, lang: "auto" }).catch((e) => {
                      setSpeaking(false);
                      const msg = String(e);
                      // 未装音色包时给可执行的指引，而不是把后端错误原文抛给用户
                      toast(msg.includes("尚未安装") ? t("floating.ttsMissing") : msg);
                    });
                  })}
                  aria-label={speaking ? t("floating.ariaStopRead") : t("floating.ariaReadAloud")}
                >
                  {speaking ? <AudioLines size={13} strokeWidth={1.75} /> : <Volume2 size={13} strokeWidth={1.75} />}
                </button>
              )}
              <button
                className="tool"
                disabled={!phase.output && !phase.text}
                onClick={guarded(() => {
                  const payload = phase.output
                    ? phase.actionId === "translate"
                      ? splitTranslate(phase.output).main
                      : phase.output
                    : phase.text;
                  navigator.clipboard.writeText(payload).catch(() => undefined);
                  setCopiedOcr(true);
                  if (copiedOcrTimerRef.current)
                    window.clearTimeout(copiedOcrTimerRef.current);
                  copiedOcrTimerRef.current = window.setTimeout(() => setCopiedOcr(false), 1200);
                })}
                aria-label={t("floating.copy")}
              >
                {copiedOcr ? CheckIcon : CopyIcon}
              </button>
              <button
                className="tool"
                onClick={guarded(closeResultWindow)}
                aria-label={t("floating.ariaClose")}
              >
                {CloseIcon}
              </button>
            </span>
          </header>
          <div className="ocr-main">
            {/* 原文区两种模式（class 切换由 CSS flex 过渡出动画）：
                原文模式（!actionId）：撑满面板全量展示，超长滚动；
                结果模式（actionId）：折叠 3 行，可展开至 220px，让位结果区。
                仅截图/钉图识别（fromOcr）展示；划词导流的原文在用户屏幕上，
                phase.text 仍保留作为动作源。
                整帧只有二维码没有文字时隐藏（没有空原文区可展示） */}
            {phase.fromOcr && (phase.text || !phase.barcodes?.length) && (
            <div
              className={`ocr-source-wrap ${
                phase.actionId ? "has-result" : "full"
              } ${phase.actionId && phase.expanded ? "expanded" : ""}`}
              style={
                phase.actionId && sourceH != null
                  ? { height: `${sourceH}px`, maxHeight: "none" }
                  : undefined
              }
            >
              {/* 原文含齐整表格时默认渲染表格预览（原始竖线源码不直观，也没人
                  手改表格源码）；「编辑」切回可编辑文本，「预览」切回渲染视图。
                  预览态不渲染 EditableSource，其 onEdit 只在编辑态触发 */}
              {(hasMarkdownTable(phase.text) || hasMathExpression(phase.text)) &&
              !phase.sourceRaw ? (
                <>
                  <div className="md ocr-source-preview">
                    <ReactMarkdown
                      remarkPlugins={mdPlugins}
                      rehypePlugins={mdRehype}
                      components={mdComponents}
                    >
                      {phase.text}
                    </ReactMarkdown>
                  </div>
                  <button
                    className="btn sm ocr-source-toggle"
                    onClick={guarded(() =>
                      setPhase((p) => (p.kind === "ocr" ? { ...p, sourceRaw: true } : p)),
                    )}
                  >
                    {t("floating.editSource")}
                  </button>
                </>
              ) : (
                <>
                  <EditableSource
                    text={phase.text}
                    sourceRef={sourceRef}
                    onEdit={(t) =>
                      setPhase((p) => (p.kind === "ocr" ? { ...p, text: t } : p))
                    }
                  />
                  {(hasMarkdownTable(phase.text) || hasMathExpression(phase.text)) && (
                    <button
                      className="btn sm ocr-source-toggle"
                      onClick={guarded(() =>
                        setPhase((p) => (p.kind === "ocr" ? { ...p, sourceRaw: false } : p)),
                      )}
                    >
                      {t("floating.previewTable")}
                    </button>
                  )}
                </>
              )}
              {/* 视觉提取中：识别原文区尚无文本，占位提示（流式输出开始即让位） */}
              {phase.vision && phase.streaming && !phase.text && !phase.actionId && (
                <div className="ocr-vision-hint">{t("floating.visionRunning")}</div>
              )}
              {/* 折叠切换钮在结果模式常驻（原文模式本就是全量，无需切换）。
                  二态只管收起 ↔ 展开：非收起态点一下收（75px 预设），收起态
                  点一下展（220px 预设），拖出的自定义高度视为展开态、点一下
                  回预设，任何状态都一下到位（此前拖动后首次点击方向感错乱，
                  已修）。不随「原文是否溢出」显隐：短原文收起会把三个显隐
                  来源全部清空，按钮整颗消失、要再拖分割条才回得来，看着像
                  点没了（2026-11-27 用户反馈为 bug）；常驻也顺带砍掉了
                  scrollHeight 测量路径（那条路曾因 flex-basis 240ms 过渡的
                  中间值把「有溢出」误判成「无溢出」丢过按钮）。短原文两档
                  高度本就一样，点击只旋转箭头，无害冗余 */}
              {phase.actionId && (
                <button
                  className="ocr-toggle"
                  onClick={guarded(() => {
                    const expandedNow = sourceH != null || phase.expanded;
                    if (expandedNow) {
                      setSourceH(null);
                      setPhase((p) => (p.kind === "ocr" ? { ...p, expanded: false } : p));
                    } else {
                      setPhase((p) => (p.kind === "ocr" ? { ...p, expanded: true } : p));
                    }
                  })}
                  aria-label={t("floating.ariaToggleSource")}
                >
                  <ChevronDown
                    size={13}
                    strokeWidth={2}
                    className={`chev-svg ${sourceH != null || phase.expanded ? "open" : ""}`}
                  />
                </button>
              )}
              {/* 分割条：覆在原文区下边线上拖动调高（仅结果模式；原文模式
                  本就撑满全量没有分割对象）。双击清除自定义高度回预设 */}
              {phase.actionId && (
                <div
                  className="ocr-split"
                  onMouseDown={startSourceSplit}
                  onDoubleClick={() => setSourceH(null)}
                  aria-hidden="true"
                />
              )}
            </div>
            )}
            {/* 二维码区（识图来源）：截图里解码出的码内容，逐条给打开/复制动作。
                只在真的解出码时出现；显隐随识图配置 vision.qr（与截图胶囊动作
                同一开关）。行样式复用 .extract-*（提取面板同一语言）。
                打开只对 http(s) 载荷出现，绝不自动打开 */}
            {vision.qr && (phase.barcodes?.length ?? 0) > 0 && (
              <div className="qr-list">
                <div className="extract-group">
                  {t("floating.group.qr")}
                  <span className="extract-count">{phase.barcodes!.length}</span>
                </div>
                {phase.barcodes!.map((item, i) => {
                  const qr = qrView(item);
                  // 局部常量收窄：闭包里 TS 不会跟随对象属性的判空
                  const qrUrl = qr.url;
                  const qrPwd = qr.wifiPassword;
                  return (
                    <div className="extract-item" key={`${item}-${i}`}>
                      <span className="extract-text">{qr.display}</span>
                      <span className="extract-acts">
                        {qrUrl && (
                          <button
                            onClick={guarded(() => {
                              invoke("open_url", { url: qrUrl }).catch(() => undefined);
                              // 纯码单条面板：打开即任务完成，结果窗自动收场
                              // （浏览器已成前台，面板留着只是清理负担）；多码
                              // 或带文本的面板保留（还有后续动作）。钉图窗不
                              // 渲染码行（PinView 只出图片视图），无误关问题
                              if (IS_OCR && !phase.text?.trim() && phase.barcodes?.length === 1) {
                                closeResultWindow();
                              }
                            })}
                          >
                            {t("floating.actOpen")}
                          </button>
                        )}
                        {qrPwd && (
                          <button
                            onClick={guarded(() => {
                              navigator.clipboard.writeText(qrPwd).catch(() => undefined);
                              setCopiedItem(item);
                              if (copiedItemTimerRef.current)
                                window.clearTimeout(copiedItemTimerRef.current);
                              copiedItemTimerRef.current = window.setTimeout(
                                () => setCopiedItem(null),
                                1200,
                              );
                            })}
                          >
                            {t("floating.qrCopyPwd")}
                          </button>
                        )}
                        <button
                          onClick={guarded(() => {
                            navigator.clipboard.writeText(item).catch(() => undefined);
                            setCopiedItem(item);
                            if (copiedItemTimerRef.current)
                              window.clearTimeout(copiedItemTimerRef.current);
                            copiedItemTimerRef.current = window.setTimeout(
                              () => setCopiedItem(null),
                              1200,
                            );
                          })}
                        >
                          {copiedItem === item ? t("floating.copied") : t("floating.copy")}
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            {phase.actionId && (
              <div className="ocr-result-scroll" ref={ocrBodyRef} onScroll={onOcrResultScroll}>
                <div className="ocr-result md">
                {phase.output ? (
                  phase.plain ? (
                    // 机器翻译：API 返回即纯文本，按原样渲染（保留换行，不做 markdown 解释）
                    <div className="plain-text">{phase.output}</div>
                  ) : (
                    <>
                      <ReactMarkdown remarkPlugins={mdPlugins} rehypePlugins={mdRehype} components={mdComponents}>
                        {(phase.actionId === "translate"
                          ? splitTranslate(phase.output).main
                          : phase.output) + (phase.streaming ? " ▍" : "")}
                      </ReactMarkdown>
                      {phase.actionId === "translate" &&
                        splitTranslate(phase.output).notes &&
                        !phase.streaming && (
                          <div className="notes md">
                            <ReactMarkdown remarkPlugins={mdPlugins} rehypePlugins={mdRehype} components={mdComponents}>
                              {splitTranslate(phase.output).notes}
                            </ReactMarkdown>
                          </div>
                        )}
                    </>
                  )
                ) : phase.error ? null : (
                  <div className="placeholder">{t("floating.thinking")}</div>
                )}
                {phase.error && (
                  <div className="error">
                    <p>{phase.error}</p>
                    {/* 重试：有动作按动作重来；识图取字没有动作（actionId 为空），
                        重新识别这张截图——此前按钮只在有动作时才响应，取字失败
                        后点了没反应 */}
                    {(phase.actionId || phase.imagePath) && (
                      <button
                        className="retry"
                        onClick={() =>
                          phase.actionId
                            ? runAction(phase.actionId)
                            : runVision(phase.imagePath, null)
                        }
                      >
                        {t("floating.retry")}
                      </button>
                    )}
                  </div>
                )}
                </div>
              </div>
            )}
            {/* 动作行：常规流内布局排在结果区之后、面板最底部（不随结果滚动）。
                单行不折行（overflow:hidden），放不下的尾部动作收进行尾「更多 ⌃」，
                点开在菜单槽位以 chips 呈现——窄窗不挤成多行。
                AI 动作（翻译/解释/总结 + 用户的自定义动作）结果内嵌滚动区；搜索为本地动作，
                用识别文本直接打开默认引擎——对识别出的书名/术语等尤其实用。
                纯码截图（无文本 + 有码）不渲染：动作都消费 phase.text，没文本可跑，
                二维码区自带打开/复制；视觉路径（text 空、无码）不受影响，动作行
                承载其流式状态 */}
            {(phase.text || !phase.barcodes?.length) && (
            <div className="ocr-actions" ref={attachActionsRow}>
              {/* 溢出测算行：全量动作的隐形副本，覆在真实行上逐项量宽 */}
              <div className="ocr-measure" ref={measureRowRef} aria-hidden="true">
                {rowActions.map((a) => renderRowSlot(a, false))}
                <span className="action-slot">
                  <button type="button" className="action more" tabIndex={-1}>
                    <ChevronDown size={13} strokeWidth={2} />
                    <b>{ocrOverflow}</b>
                  </button>
                </span>
              </div>
              {rowActions.slice(0, rowActions.length - ocrOverflow).map((a) => renderRowSlot(a, true))}
              {/* 溢出收纳钮：hover 驻留自动展开（data-trig 接入 §B.2 驻留机制，
                  与胶囊条同款），点按切换；命中区经 .more-slot 外扩更好命中 */}
              {ocrOverflow > 0 && (
                <span className="action-slot more-slot">
                  <button
                    className={`action more ${menu === "overflow" || menu?.startsWith("pmenu:") ? "open" : ""}`}
                    data-trig="overflow"
                    aria-label={t("floating.ariaMoreActions", { n: ocrOverflow })}
                    onClick={guarded(() =>
                      switchMenu(
                        menu === "overflow" || menu?.startsWith("pmenu:")
                          ? null
                          : "overflow",
                      ),
                    )}
                  >
                    <ChevronDown
                      size={13}
                      strokeWidth={2}
                      className={`chev-svg ${menu === "overflow" || menu?.startsWith("pmenu:") ? "open" : ""}`}
                    />
                    <b>{ocrOverflow}</b>
                  </button>
                </span>
              )}
              {/* 回到底部：悬浮于结果区右下、动作行上方（流式 + 用户上翻时出现） */}
              {phase.streaming && !ocrStick && (
                <button
                  className="jump-down"
                  onClick={guarded(ocrJumpToBottom)}
                  aria-label={t("floating.ariaJumpDown")}
                >
                  <ChevronDown size={13} strokeWidth={2} />
                </button>
              )}
            </div>
            )}
          </div>
          {/* ⌄ 槽位子菜单（§B.5.3 行 ⌄ 同规则）：绝对定位浮层——锚在动作行上方，
              左缘对齐触发槽位（定位 effect 摆位）、底边距行上缘 8px；限宽换行
              向上生长、限高内滚；临时遮盖正文属浮层语义。窗口生长机制
              （RESULT_MENU_GROW + 冻结/解冻）随之退役——尺寸模型回到
              「只由拖动/预设改变」。chips 跟面板配色，悬停/选中只变文字色。
              动效（2026-10-20 定稿）：入场在内层 .mflow（key=菜单值，兄弟切换
              重放），纯收起时容器挂 .m-out 淡出（fading 快照续挂旧内容） */}
          <div className={`ocr-menu-slot ${slotGhost ? "m-out" : ""}`}>
            {slotVal === "translate" && enabledTranslates.length > 1 && (
              <div key="translate" className={`mflow ${slotGhost ? "still" : ""}`}>
                {enabledTranslates.map((s) => (
                  <button
                    key={s.id}
                    className="chip"
                    onClick={guarded(() => {
                      setUsedTranslate(s.id); // 点击哪个哪个选中
                      setMenu(null);
                      runAction("translate", s.id);
                    })}
                  >
                    {t(s.label)}
                  </button>
                ))}
              </div>
            )}
            {slotVal === "search" && enabledEngines.length > 1 && (
              <div key="search" className={`mflow ${slotGhost ? "still" : ""}`}>
                {enabledEngines.map((e) => (
                  <button
                    key={e.name}
                    className="chip"
                    onClick={guarded(() => {
                      setUsedEngine(e.name); // 点击哪个哪个选中
                      setMenu(null);
                      openEngine(e, phase.text);
                    })}
                  >
                    {e.name}
                  </button>
                ))}
              </div>
            )}
            {slotVal === "obsidian" && (
              <div key="obsidian" className={`mflow ${slotGhost ? "still" : ""}`}>
                {(
                  [
                    ["note", t("floating.targetNote")],
                    ["task", t("floating.targetTask")],
                    ["card", t("floating.targetCard")],
                  ] as Array<[string, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    className="chip"
                    onClick={guarded(() => {
                      setMenu(null);
                      runAction("obsidian", undefined, undefined, key);
                    })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {slotVal === "anki" && (
              <div key="anki" className={`mflow ${slotGhost ? "still" : ""}`}>
                {COMPANION_ITEMS.map((i) => (
                  <button
                    key={i.deck}
                    className="chip"
                    onClick={guarded(() => {
                      setMenu(null);
                      runAction("anki", undefined, undefined, i.deck);
                    })}
                  >
                    {i.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {/* 溢出收纳浮层：竖排胶囊堆（§B.5.2 定稿）——无容器卡，每颗胶囊
              独立浮层（实底+发丝+投影，CSS .rail），堆内右对齐成列，右缘贴
              内容区、底边让出「回到底部」带；带子操作的胶囊尾部 ‹ 指向横向
              chips 的弹出方向。DOM 挂在 .panel 下：.ocr-actions（单行收纳
              裁切）与 .ocr-main（菜单生长兜底）都 overflow:hidden，向上出界
              必被裁切，面板是第一个不裁切的定位锚。点胶囊执行并收起 */}
          {(railLive || railGhost) && ocrOverflow > 0 && (
            <div
              className={`pop overflow rail ${
                phase.streaming && !ocrStick ? "rail-lift" : ""
              } ${railGhost ? "m-out" : ""}`}
            >
              {rowActions.slice(rowActions.length - ocrOverflow).map((a) => (
                <span
                  key={a.id}
                  className={`pitem ${menu === `pmenu:${a.id}` ? "open" : ""}`}
                  data-pill={a.id}
                >
                  <button
                    className="action"
                    onClick={guarded(() => {
                      setMenu(null);
                      if (a.id === "translate") setUsedTranslate(null);
                      if (a.id === "search") setUsedEngine(null);
                      runAction(a.id);
                    })}
                  >
                    <span className="ic">{iconOf(a.id, a.icon)}</span>
                    <span>{actionLabel(a)}</span>
                  </button>
                  {entryHasMenu(a.id) && (
                    <button
                      className={`pchev ${menu === `pmenu:${a.id}` ? "open" : ""}`}
                      data-trig={`pmenu:${a.id}`}
                      aria-label={
                        a.id === "translate"
                          ? t("floating.ariaMoreTranslate")
                          : a.id === "search"
                            ? t("floating.ariaMoreSearch")
                            : t("floating.ariaTargets")
                      }
                      onClick={guarded(() =>
                        switchMenu(
                          menu === `pmenu:${a.id}`
                            ? "overflow"
                            : (`pmenu:${a.id}` as
                                | "pmenu:translate"
                                | "pmenu:search"
                                | "pmenu:obsidian"
                                | "pmenu:anki"),
                        ),
                      )}
                    >
                      {/* ‹ 指向 chips 实际弹出方向（左侧级联，§B.5.3） */}
                      <ChevronLeft size={14} strokeWidth={2} />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
          {/* 子菜单：横向 chips 行侧级联（§B.5.3）——独立浮层无容器，定位
              effect 摆到触发胶囊左侧（右缘距 6px、垂直居中）；限宽换行、
              行右对齐；点 chip 执行并收起全部。带 .pop 类：纳入「点外收起」
              的浮层判定，避免 mousedown 收起导致 click 丢失。入场在内层
              .mflow（key=菜单值，pmenu 兄弟切换重放），纯收起/收回主堆时
              容器挂 .m-out 淡出（fading 快照续挂，定位 effect 对 menu=null
              早退、inline 摆位原样保留） */}
          {pmenuVal !== null && ocrOverflow > 0 && (
            <div className={`pop hchips ${pmenuGhost ? "m-out" : ""}`} ref={railChipsRef}>
              <div key={pmenuVal} className={`mflow ${pmenuGhost ? "still" : ""}`}>
                {pmenuVal === "pmenu:translate" &&
                  enabledTranslates.map((s) => (
                    <button
                      key={s.id}
                      className="chip"
                      onClick={guarded(() => {
                        setUsedTranslate(s.id);
                        setMenu(null);
                        runAction("translate", s.id);
                      })}
                    >
                      {t(s.label)}
                    </button>
                  ))}
                {pmenuVal === "pmenu:search" &&
                  enabledEngines.map((e) => (
                    <button
                      key={e.name}
                      className="chip"
                      onClick={guarded(() => {
                        setUsedEngine(e.name);
                        setMenu(null);
                        openEngine(e, phase.text);
                      })}
                    >
                      {e.name}
                    </button>
                  ))}
                {pmenuVal === "pmenu:obsidian" &&
                  ([["note", t("floating.targetNote")], ["task", t("floating.targetTask")], ["card", t("floating.targetCard")]] as Array<[string, string]>).map(
                    ([key, label]) => (
                      <button
                        key={key}
                        className="chip"
                        onClick={guarded(() => {
                          setMenu(null);
                          runAction("obsidian", undefined, undefined, key);
                        })}
                      >
                        {label}
                      </button>
                    ),
                  )}
                {pmenuVal === "pmenu:anki" &&
                  COMPANION_ITEMS.map((i) => (
                    <button
                      key={i.deck}
                      className="chip"
                      onClick={guarded(() => {
                        setMenu(null);
                        runAction("anki", undefined, undefined, i.deck);
                      })}
                    >
                      {i.label}
                    </button>
                  ))}
              </div>
            </div>
          )}
          {IS_OCR && (
            <>
              <div className="resize-handle" onMouseDown={startResultResize} />
              <div className="resize-handle-v" onMouseDown={startResultResizeV} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** 进程路径 → 应用名（取末段、去 .app 后缀）："…/Safari.app/Contents/…" → Safari */
/** 模板 {text} 所在行的引用前缀：{text} 之前、最后一个换行之后的字面量。
    多行正文逐行续上前缀才能保持与列表项的嵌套（首行带 {time}/{source} 占位符，
    不能把 {text} 之前的整段拿来当逐行前缀，否则每行都会长出一条未替换的列表项） */
function lastLinePrefix(tpl: string): string {
  const head = tpl.slice(0, tpl.indexOf("{text}"));
  return head.slice(head.lastIndexOf("\n") + 1);
}

function appNameFrom(path: string): string {
  const last = path.split("/").filter(Boolean).pop() ?? "";
  return last.replace(/\.app$/i, "") || t("floating.unknownApp");
}
