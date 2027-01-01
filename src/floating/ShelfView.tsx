// src/floating/ShelfView.tsx —— 暂存架窗口（label = shelf）的渲染端。
// 自包含组件（仿 PinView.tsx）：只依赖 shelf_* 命令、shelf://changed 事件与
// 设置快照，不碰浮动条 / 结果窗的任何状态。
//
// 布局：展开态 = 标题栏 + 条目列表（空态一句引导）+ 底部动作行；折叠态 = 贴边窄条。
// 尺寸两个来源：宽度 = 用户偏好（拖左缘调宽，400–560，记忆落盘）；高度 = 内容测量
// 回填（窗口尺寸由内容测量回填）。宽度不随内容变，所以不会出现「测量 → 改窗口 →
// 布局变 → 再测量」的死循环。
//
// 整批动作一律导流到既有结果窗（push_selection_result）：AI 结果复用结果窗的
// 流式渲染 / 复制 / 朗读 / 存笔记，存入 Obsidian / Anki 复用既有模板与写入逻辑，
// 架窗自己不重复实现一遍。
//
// 底部动作行由设置驱动：内置三件 + 确定性出口（复制）+ 暂存架专属自定义 AI 动作
// + 已接入的出口（Obsidian / Anki，未接入不出现），显隐与顺序读 settings.shelfActions /
// shelfActionOrder（设置 › 暂存架 › 动作行）。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Check, ChevronRight, Inbox, Trash2 } from "lucide-react";
import { t, useLocale } from "../shared/i18n";
import type { Settings } from "../shared/types";
import { shelfCustomDefs } from "../shared/actions";
import { CloseIcon, iconOf } from "./icons";

/** 卡片四周透明出血（逻辑 px）：与 floating.css .shelf-card / .shelf-tab 的
 *  margin、结果窗 FLOAT_PAD 三处同步 */
const PAD = 8;

/** 卡片宽度范围（逻辑 px）：与 Rust shelf.rs 的 MIN_WIDTH / MAX_WIDTH 同步。
    宽度是用户偏好——有人喜欢窄、有人喜欢宽，不写死；但下限 400 是可读性底线
    （320 时条目两行截断只显示二十来个字、动作按钮刚好卡满一行） */
const W_MIN = 400;
const W_MAX = 560;
const W_DEFAULT = 400;
const clampW = (w: number) => Math.min(W_MAX, Math.max(W_MIN, Math.round(w)));

/** 整批送 AI 的文本上限（字符）：超出提示分批，不发请求 */
const MAX_BATCH_CHARS = 12000;

/** 内置动作 id（数组顺序 = 默认顺序）；copy 与两个出口为确定性动作，其余为 AI 动作。
    obsidian / anki 只在已接入时出现，未接入时既不在架窗也不在设置页 */
const BUILTIN_IDS = [
  "shelfSummarize",
  "shelfCompare",
  "shelfTable",
  "copy",
  "obsidian",
  "anki",
] as const;

interface ShelfItem {
  id: number;
  text: string;
  truncated: boolean;
  sourceApp: string;
  sourceUrl: string;
  createdAt: number;
}

interface RowAction {
  id: string;
  label: string;
  enabled: boolean;
  hint?: string;
  run: () => void;
  /** 自定义动作的 lucide 图标名（内置动作不带，走 icons.tsx 的 ICONS 表） */
  icon?: string;
  /** 复制类按钮：点完短暂显示「已复制」（图标同步换成对勾） */
  copies?: boolean;
}

/** 排序权重：用户排过的按 shelfActionOrder，其余按默认顺序（内置在前、自定义在后）。
    内置与自定义共用一张行序表——设置页把它们混排在同一张卡，组内组间都能拖 */
function orderRank(id: string, order: string[], customIds: string[]): number {
  const i = order.indexOf(id);
  if (i >= 0) return i;
  const b = (BUILTIN_IDS as readonly string[]).indexOf(id);
  if (b >= 0) return 1000 + b;
  return 2000 + Math.max(0, customIds.indexOf(id));
}

/** 来源应用展示名：进程路径取末段，去掉 .app 后缀 */
function appName(path: string): string {
  if (!path) return t("floating.unknownApp");
  const seg = path.split("/").filter(Boolean).pop() ?? path;
  return seg.replace(/\.app$/i, "");
}

function hostOf(url: string): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function timeOf(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 整批文本：编号 + 正文 + 来源行（提示词约定「（来源：…）」行只是出处信息） */
function batchText(items: ShelfItem[]): string {
  return items
    .map((it, i) => {
      const meta = [appName(it.sourceApp), hostOf(it.sourceUrl)].filter(Boolean).join(" · ");
      return `【${i + 1}】${it.text}${meta ? `\n（来源：${meta}）` : ""}`;
    })
    .join("\n\n");
}

function plainText(items: ShelfItem[]): string {
  return items.map((it) => it.text).join("\n\n");
}

export default function ShelfView() {
  // 界面语言：订阅 locale store（aria-label 渲染期 t() 取词）
  useLocale();
  const [items, setItems] = useState<ShelfItem[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);
  const [hint, setHint] = useState("");
  /** 设置快照：动作行显隐 / 顺序 / 出口可用性都从这里来 */
  const [cfg, setCfg] = useState<Settings | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const tabRef = useRef<HTMLButtonElement | null>(null);
  const copiedTimer = useRef<number | undefined>(undefined);
  const copiedAllTimer = useRef<number | undefined>(undefined);
  /** 卡片宽度：设置里的用户偏好；拖拽期间由 resizeRef 接管（此时不回读设置） */
  const [width, setWidth] = useState(W_DEFAULT);
  const widthRef = useRef(W_DEFAULT);

  const reload = useCallback(() => {
    invoke<ShelfItem[]>("shelf_list")
      .then(setItems)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    reload();
    invoke<boolean>("shelf_get_collapsed")
      .then(setCollapsed)
      .catch(() => undefined);
    // 架内变化由 Rust 广播（入架 / 删除 / 清空 / 重排 / 关闭总开关都发）——次要通道，
    // 主通道是下面 __shelfReload 的 eval 直调。StrictMode 双挂载防护：cleanup 先于
    // listen().then 执行时在 then 里自行解绑（同 useCaptureSession 的做法），
    // 否则第二次挂载的监听会被第一次的清理误摘
    let cancelled = false;
    let un: (() => void) | null = null;
    void listen("shelf://changed", () => reload()).then((f) => {
      if (cancelled) f();
      else un = f;
    });
    return () => {
      cancelled = true;
      un?.();
    };
  }, [reload]);

  // Rust 侧直调刷新（主通道）：常驻窗口的 listen 注册时序不稳（toast 已实证改用
  // eval 直调），emit_changed 里对架窗 eval 一次 `window.__shelfReload()`
  useEffect(() => {
    const w = window as unknown as { __shelfReload?: () => void };
    w.__shelfReload = () => reload();
    return () => {
      delete w.__shelfReload;
    };
  }, [reload]);

  // 窗口重新可见时重拉：隐藏期间 webview 可能被系统节流，架内变化事件未必被处理
  // （Rust 侧在唤出时也会补发一次 shelf://changed，此处是前端兜底）
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  // 设置里的宽度（用户偏好）→ 本地状态；拖拽期间不回读，避免与拖拽抢
  useEffect(() => {
    const w = cfg?.shelfWidth;
    if (typeof w !== "number" || resizeRef.current) return;
    const c = clampW(w);
    widthRef.current = c;
    setWidth(c);
  }, [cfg?.shelfWidth]);

  // 设置快照：动作行显隐 / 顺序、出口可用性（vault 非空 / deck 非空 / 默认模型齐备）
  useEffect(() => {
    const load = () => {
      invoke<Settings>("get_settings")
        .then(setCfg)
        .catch(() => undefined);
    };
    load();
    // StrictMode 双挂载防护（同上）：清理早于 listen().then 时在 then 里自行解绑
    let cancelled = false;
    let un: (() => void) | null = null;
    void listen("settings://changed", load).then((f) => {
      if (cancelled) f();
      else un = f;
    });
    return () => {
      cancelled = true;
      un?.();
    };
  }, []);

  const ready = useMemo(
    () => ({
      model: (cfg?.providers ?? []).some(
        (p) =>
          p.id === cfg?.defaultProviderId && p.apiKey.trim() !== "" && p.model.trim() !== "",
      ),
      obsidian: Boolean(cfg?.obsidian?.vaultPath),
      anki: Boolean(cfg?.anki?.deck),
    }),
    [cfg],
  );

  // 尺寸同步：卡片（内容高度）+ 出血 → 窗口尺寸。ResizeObserver 覆盖字体
  // 落位、条目增删、长文本换行与动作行换行；卡片宽度固定，故不会与窗口尺寸互锁
  useLayoutEffect(() => {
    const el = collapsed ? tabRef.current : cardRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      invoke("shelf_set_size", {
        width: r.width + 2 * PAD,
        height: r.height + 2 * PAD,
        // 拖右缘时左缘固定（拖左缘时右缘固定）——由拖拽中的手柄决定
        anchorLeft: anchorLeftRef.current,
      }).catch(() => undefined);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [collapsed, items.length, cfg]);

  // ---- 自定义拖拽：位移换算成窗口目标位置，Rust 侧钳制在屏幕内后落位
  //      （与结果窗 / 钉图同一范式；系统拖动无法钳制边界）
  const dragRef = useRef<{ sx: number; sy: number; wx: number; wy: number } | null>(null);
  /** 调宽拖拽：两侧都能拖——拖左缘时右缘固定、拖右缘时左缘固定（Rust 按 anchorLeft 落位）。
      架窗可被拖到屏幕任意位置，只给一个方向会让"移到左边却只有右边缘能调"很别扭 */
  const resizeRef = useRef<{ sx: number; sw: number; edge: "left" | "right" } | null>(null);
  /** 拖拽期间告诉 Rust 锚定哪一侧（拖右缘 → 左缘固定）；松手后复位 */
  const anchorLeftRef = useRef(false);

  const onDragStart = (e: ReactMouseEvent) => {
    if (e.button !== 0) return;
    invoke<{ x: number; y: number } | null>("shelf_window_pos")
      .then((p) => {
        if (!p) return;
        dragRef.current = { sx: e.screenX, sy: e.screenY, wx: p.x, wy: p.y };
      })
      .catch(() => undefined);
  };

  const onResizeStart = (e: ReactMouseEvent, edge: "left" | "right") => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = { sx: e.screenX, sw: widthRef.current, edge };
    anchorLeftRef.current = edge === "right";
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const r = resizeRef.current;
      if (r) {
        // 拖左缘：向左 = 变宽（右缘固定）；拖右缘：向右 = 变宽（左缘固定）
        const delta = r.edge === "left" ? r.sx - e.screenX : e.screenX - r.sx;
        const w = clampW(r.sw + delta);
        widthRef.current = w;
        setWidth(w);
        return;
      }
      const d = dragRef.current;
      if (!d) return;
      invoke("move_shelf", {
        x: d.wx + (e.screenX - d.sx),
        y: d.wy + (e.screenY - d.sy),
      }).catch(() => undefined);
    };
    const onUp = () => {
      if (resizeRef.current) {
        resizeRef.current = null;
        anchorLeftRef.current = false;
        // 松手才落盘：拖拽期间每帧改宽度不该写设置文件
        invoke("shelf_set_width", { width: widthRef.current }).catch(() => undefined);
      }
      dragRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  // Esc 收起窗口（条目保留在内存，下次显示仍在——隐藏 ≠ 清空）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") invoke("shelf_hide").catch(() => undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggle = (next: boolean) => {
    setCollapsed(next);
    invoke("shelf_set_collapsed", { collapsed: next }).catch(() => undefined);
  };

  const remove = (id: number) => {
    invoke("shelf_remove", { id })
      .then(reload)
      .catch(() => undefined);
  };

  const clear = () => {
    invoke("shelf_clear")
      .then(reload)
      .catch(() => undefined);
  };

  const copy = (item: ShelfItem) => {
    navigator.clipboard
      .writeText(item.text)
      .then(() => {
        setCopiedId(item.id);
        window.clearTimeout(copiedTimer.current);
        copiedTimer.current = window.setTimeout(() => setCopiedId(null), 1200);
      })
      .catch(() => undefined);
  };

  /** 整批复制为纯文本（条目间空行分隔） */
  const copyAll = () => {
    navigator.clipboard
      .writeText(plainText(items))
      .then(() => {
        setCopiedAll(true);
        window.clearTimeout(copiedAllTimer.current);
        copiedAllTimer.current = window.setTimeout(() => setCopiedAll(false), 1200);
      })
      .catch(() => undefined);
  };

  /** 整批导流到结果窗并自动执行该动作（内置 AI 三件 / 自定义动作 / 存 Obsidian / 存 Anki） */
  const runBatch = (actionId: string, checkLength: boolean) => {
    const text = batchText(items);
    if (checkLength && text.length > MAX_BATCH_CHARS) {
      setHint(t("shelf.tooLong"));
      window.setTimeout(() => setHint(""), 2400);
      return;
    }
    invoke("push_selection_result", {
      text,
      actionId,
      service: null,
      pid: 0,
      sourceApp: "",
    }).catch(() => undefined);
    // 动作后自动折叠：让出视觉给结果窗，架窗缩成贴边窄条——状态不丢，
    // 点一下窄条即可展开继续处理（连续动作不用记快捷键）
    setCollapsed(true);
    invoke("shelf_set_collapsed", { collapsed: true }).catch(() => undefined);
  };

  // 底部动作行：内置三件 + 自定义 AI 动作 + 确定性出口（复制 / 已接入的 Obsidian、Anki），
  // 按设置显隐与排序；AI 动作在未配置模型时置灰（悬停给原因），不隐藏。
  // 内置三件的显示名走 action.shelf*（与结果窗标题、设置页同一词条源）——
  // 架窗按钮是用户认识这些动作的地方，名字必须与另外两处一致
  const { aiRow, outRow } = useMemo(() => {
    const hidden = cfg?.shelfActions ?? {};
    const order = cfg?.shelfActionOrder ?? [];
    // 暂存架专属自定义动作（与胶囊池分池）：只取启用且写了提示词的
    const customs = shelfCustomDefs(cfg?.shelfCustomActions);
    const customIds = (cfg?.shelfCustomActions ?? []).map((c) => c.id);
    const noModel = ready.model ? undefined : t("shelf.noModel");
    const all: RowAction[] = [
      {
        id: "shelfSummarize",
        label: t("action.shelfSummarize"),
        enabled: ready.model,
        hint: noModel,
        run: () => runBatch("shelfSummarize", true),
      },
      {
        id: "shelfCompare",
        label: t("action.shelfCompare"),
        enabled: ready.model,
        hint: noModel,
        run: () => runBatch("shelfCompare", true),
      },
      {
        id: "shelfTable",
        label: t("action.shelfTable"),
        enabled: ready.model,
        hint: noModel,
        run: () => runBatch("shelfTable", true),
      },
      ...customs.map((c) => ({
        id: c.id,
        label: c.label || t("common.unnamed"),
        enabled: ready.model,
        hint: noModel,
        icon: c.icon,
        run: () => runBatch(c.id, true),
      })),
      {
        id: "copy",
        label: t("shelf.copyAll"),
        enabled: true,
        run: copyAll,
        copies: true,
      },
      // 出口入口：只在已接入时出现（未接入时设置页也没有对应行，
      // 「开了却不显示」的困惑因此不存在），出现后与其它按钮一样可开关、可排序
      ...(ready.obsidian
        ? [
            {
              id: "obsidian",
              label: t("shelf.saveObsidian"),
              enabled: true,
              run: () => runBatch("obsidian", false),
            },
          ]
        : []),
      ...(ready.anki
        ? [
            {
              id: "anki",
              label: t("shelf.saveAnki"),
              enabled: true,
              run: () => runBatch("anki", false),
            },
          ]
        : []),
    ];
    const visible = all
      .filter((a) => hidden[a.id] !== false)
      .sort((a, b) => orderRank(a.id, order, customIds) - orderRank(b.id, order, customIds));
    const isExport = (id: string) => id === "copy" || id === "obsidian" || id === "anki";
    return {
      aiRow: visible.filter((a) => !isExport(a.id)),
      outRow: visible.filter((a) => isExport(a.id)),
    };
    // batchText / copyAll 读 items，配置与条目都要进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg, ready, items]);

  if (collapsed) {
    return (
      <div className="shelf-stage">
        <button
          type="button"
          className="shelf-tab"
          ref={tabRef}
          onMouseDown={onDragStart}
          onClick={() => toggle(false)}
          aria-label={t("shelf.ariaExpand")}
        >
          <span className="shelf-tab-ic">
            <Inbox size={14} strokeWidth={1.75} />
          </span>
          <b className="shelf-count">{items.length}</b>
        </button>
      </div>
    );
  }

  return (
    <div className="shelf-stage">
      <div className="shelf-card" ref={cardRef} style={{ width }}>
        {/* 两侧调宽手柄：拖左缘右缘固定、拖右缘左缘固定；松手才落盘 */}
        <span
          className="shelf-resize"
          title={t("shelf.resizeTitle")}
          onMouseDown={(e) => onResizeStart(e, "left")}
        />
        <span
          className="shelf-resize right"
          title={t("shelf.resizeTitle")}
          onMouseDown={(e) => onResizeStart(e, "right")}
        />
        <header className="shelf-head" onMouseDown={onDragStart}>
          <span className="shelf-title">
            <span className="ic">
              <Inbox size={14} strokeWidth={1.75} />
            </span>
            {t("shelf.title")}
            <span className="shelf-count">{items.length}</span>
          </span>
          <span className="shelf-tools">
            <button
              type="button"
              className="tool"
              aria-label={t("shelf.ariaClear")}
              disabled={items.length === 0}
              onClick={clear}
            >
              <Trash2 size={13} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="tool"
              aria-label={t("shelf.ariaCollapse")}
              onClick={() => toggle(true)}
            >
              <ChevronRight size={14} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="tool"
              aria-label={t("shelf.ariaClose")}
              onClick={() => invoke("shelf_hide").catch(() => undefined)}
            >
              {CloseIcon}
            </button>
          </span>
        </header>

        {items.length === 0 ? (
          <div className="shelf-empty">{t("shelf.empty")}</div>
        ) : (
          <>
            <div className="shelf-list">
              {items.map((item, i) => {
                const host = hostOf(item.sourceUrl);
                return (
                  <div className="shelf-item" key={item.id}>
                    <span className="shelf-idx">{i + 1}</span>
                    <div className="shelf-body">
                      <div className="shelf-text">
                        {item.text}
                        {item.truncated && <span className="shelf-trunc">…</span>}
                      </div>
                      <div className="shelf-meta">
                        <span className="shelf-meta-text">
                          {appName(item.sourceApp)} · {timeOf(item.createdAt)}
                          {host && <> · {host}</>}
                        </span>
                        {/* 行操作与来源行同行、落在行尾：不压正文，正文也不必再渐隐让位 */}
                        <span className="shelf-acts">
                          <button type="button" onClick={() => copy(item)}>
                            {copiedId === item.id ? t("floating.copied") : t("shelf.copy")}
                          </button>
                          <button type="button" onClick={() => remove(item.id)}>
                            {t("shelf.remove")}
                          </button>
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <footer className="shelf-foot">
              {aiRow.length > 0 && (
                <span className="shelf-foot-group">
                  {aiRow.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className="shelf-chip"
                      disabled={!a.enabled}
                      title={a.hint}
                      onClick={a.run}
                    >
                      <span className="ic">{iconOf(a.id, a.icon)}</span>
                      <span>{a.label}</span>
                    </button>
                  ))}
                </span>
              )}
              <span className="shelf-foot-group">
                {outRow.map((a) => (
                  <button key={a.id} type="button" className="shelf-chip" onClick={a.run}>
                    <span className="ic">
                      {a.copies && copiedAll ? (
                        <Check size={14} strokeWidth={2} />
                      ) : (
                        iconOf(a.id, a.icon)
                      )}
                    </span>
                    <span>{a.copies && copiedAll ? t("shelf.copiedAll") : a.label}</span>
                  </button>
                ))}
              </span>
              {hint && <span className="shelf-hint">{hint}</span>}
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
