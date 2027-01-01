// 暂存架页：容量 + 动作行配置（内置与自定义动作**混排在同一张卡**）。
//
// 本页**没有总开关**：功能的唯一开关是「划词」页动作卡里的「暂存」（settings.actions.shelf）。
// 两个开关管同一件事必然打架（用户 2027-01-01 反馈），所以这里只做两件事：
// 关着时整页锁死并给一个「去开启」跳转，开着时才是可配置状态。
//
// 为什么不用两张卡：架窗底部是一行横向按钮，顺序直接决定谁在前面。拆成两张卡后
// 跨组顺序在设置页**看不见**（行仍留在各自的卡里，只有架窗顺序变了）——排序变成
// 盲操作。划词页早已为此把内置与自定义混排在一张卡（见 CapturePage 注释：分成两张
// 卡会让自造动作永远排在内置之后）。这里同一取舍：shelfActionOrder 是唯一顺序真相，
// 内置与自定义（s: 前缀）混排、组内组间都能拖。
//
// 显隐两套：内置存 shelfActions，自定义存动作对象自身（enabled）。
// 自定义动作与胶囊池（settings.customActions）**分池**：批处理与单条的提示词语义
// 不同（"把这一批…" vs "把这段…"），在这里建的动作只出现在架窗，不会跑到胶囊里。
//
// 「新建 AI 动作」按钮放在卡片**外面**：它不是卡里的一行，混在行尾会让它看起来
// 像是给内置行加东西（用户 2027-01-01 反馈）。
//
// Obsidian / Anki 出口**配置了才有行**（未接入不显示，出现后可拖拽与开关）——
// 不需要「随接入配置自动出现」这类解释性脚注，也不会出现「开了却不显示」。
//
// 提示词的集中编辑在同分组的「提示词」页（ShelfPromptsPage）；本页的编辑模态也带
// 提示词字段，因为「写提示词 → 就地试跑 → 改」必须在一个闭环里完成。
import { useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { GripVertical, Plus, SquarePen } from "lucide-react";
import { Modal } from "../../shared/Modal";
import { aiChat } from "../../shared/ai";
import { SHELF_ACTION_IDS, SHELF_CUSTOM_ID_PREFIX } from "../../shared/actions";
import type { CustomAction, Settings } from "../../shared/types";
import type { PageProps } from "./types";
import { t, useLocale } from "../../shared/i18n";

/** 内置动作 id（数组顺序 = 默认顺序）；copy 为确定性出口，其余为 AI 动作 */
const SHELF_BUILTIN_IDS = ["shelfSummarize", "shelfCompare", "shelfTable", "copy"];
/** 自定义动作上限（与胶囊池同一量级） */
const CUSTOM_MAX = 10;
/** 容量范围：与 Rust shelf.rs 的 MIN_CAPACITY / MAX_CAPACITY 同一套钳制 */
const CAP_MIN = 5;
const CAP_MAX = 200;

/** 架窗动作行的完整 id 序列：用户排过的在前，其余按默认顺序（内置 → 出口 → 自定义）。
    Obsidian / Anki **配置了才有行**（未接入不显示）——因此不存在「开了却不显示」，
    也不需要一句解释性的脚注 */
function shelfActionIds(s: Settings): string[] {
  const custom = (s.shelfCustomActions ?? []).map((c) => c.id);
  const exports = [
    ...(s.obsidian?.vaultPath ? ["obsidian"] : []),
    ...(s.anki?.deck ? ["anki"] : []),
  ];
  const defaults = [...SHELF_BUILTIN_IDS, ...exports];
  const order = s.shelfActionOrder ?? [];
  const rank = (id: string) => {
    const i = order.indexOf(id);
    if (i >= 0) return i;
    const b = defaults.indexOf(id);
    return b >= 0 ? 1000 + b : 2000 + Math.max(0, custom.indexOf(id));
  };
  return [...new Set([...order, ...defaults, ...custom])]
    .filter((id) => defaults.includes(id) || custom.includes(id))
    .sort((a, b) => rank(a) - rank(b));
}

export default function ShelfPage({
  settings,
  patch,
  saveNow,
  setPage,
}: PageProps & { setPage: (p: "capture") => void }) {
  useLocale(); // 界面语言变化时重渲染（文案经 t() 取词）
  const customs = settings.shelfCustomActions ?? [];
  const customById = (id: string) => customs.find((c) => c.id === id);
  const isAi = (id: string) => (SHELF_ACTION_IDS as readonly string[]).includes(id);
  /** 功能是否关着：唯一开关是「划词」页动作卡里的「暂存」（settings.actions.shelf） */
  const off = settings.actions.shelf === false;

  // ---- 容量输入：草稿只在编辑期间存在（null = 跟随设置），失焦 / 回车时钳制提交。
  // 不每次按键落盘——输入框中间态（空串、半个数字）不该写进设置文件
  const [capDraft, setCapDraft] = useState<string | null>(null);
  const capValue = capDraft ?? String(settings.shelfCapacity);
  const commitCap = () => {
    const raw = capValue.trim();
    const n = raw === "" ? NaN : Math.round(Number(raw));
    // 空 / 非法输入回到当前值，不改设置；越界钳制到范围内
    const next = Number.isFinite(n)
      ? Math.min(CAP_MAX, Math.max(CAP_MIN, n))
      : settings.shelfCapacity;
    setCapDraft(null);
    if (next === settings.shelfCapacity) return;
    patch({ shelfCapacity: next });
    saveNow?.();
  };

  // ---- 自定义动作编辑模态（名称 / 提示词 / 试跑 / 删除都在模态里完成）----
  const [actionModal, setActionModal] = useState<string | null>(null);
  /** 试跑样例文本：按动作 id 存在组件内，不落盘——它是预览输入，不是配置 */
  const [trySample, setTrySample] = useState<Record<string, string>>({});
  /** 试跑结果留在父组件：关掉模态不该打断正在流的输出 */
  const [tryRun, setTryRun] = useState<{
    id: string;
    out: string;
    running: boolean;
    error?: string;
  } | null>(null);
  const tryRunRef = useRef(0);
  /** 删除按钮的二次确认态（模态上不再叠 Confirm，避免两层 Esc） */
  const [delArm, setDelArm] = useState(false);

  const openActionModal = (id: string) => {
    tryRunRef.current++;
    setTryRun(null);
    setDelArm(false);
    setActionModal(id);
  };

  /** 关闭模态 = 即时落盘（完成 / × / Esc / 点遮罩共用路径）：编辑在每次按键时
      已写入本地状态，这里统一持久化——本页没有「保存更改」按钮 */
  const closeActionModal = () => {
    tryRunRef.current++;
    setTryRun(null);
    setDelArm(false);
    setActionModal(null);
    saveNow?.();
  };

  const updateCustom = (id: string, p: Partial<CustomAction>) => {
    patch((s) => ({
      shelfCustomActions: (s.shelfCustomActions ?? []).map((c) =>
        c.id === id ? { ...c, ...p } : c,
      ),
    }));
  };

  const addCustom = () => {
    if (customs.length >= CUSTOM_MAX) return;
    const id = `${SHELF_CUSTOM_ID_PREFIX}${Date.now().toString(36)}`;
    patch((s) => ({
      shelfCustomActions: [
        ...(s.shelfCustomActions ?? []),
        { id, name: t("capture.newAction"), prompt: "", enabled: true },
      ],
      // 行序表补上新 id：追加在末尾，用户拖把手调整
      shelfActionOrder: [...shelfActionIds(s), id],
    }));
    openActionModal(id);
  };

  const removeCustom = (id: string) => {
    patch((s) => ({
      shelfCustomActions: (s.shelfCustomActions ?? []).filter((c) => c.id !== id),
      shelfActionOrder: (s.shelfActionOrder ?? []).filter((x) => x !== id),
    }));
    tryRunRef.current++;
    setTryRun(null);
    setDelArm(false);
    setActionModal(null);
    saveNow?.();
  };

  /** 试跑：走默认模型服务（Rust 读的是已落盘的配置，未保存的改动不生效） */
  const runTry = (c: CustomAction) => {
    if (!c.prompt.trim()) {
      setTryRun({ id: c.id, out: "", running: false, error: t("capture.tryNeedPrompt") });
      return;
    }
    const sample = (trySample[c.id] ?? "").trim();
    if (!sample) {
      setTryRun({ id: c.id, out: "", running: false, error: t("capture.tryNeedSample") });
      return;
    }
    const runId = ++tryRunRef.current;
    let full = "";
    setTryRun({ id: c.id, out: "", running: true });
    aiChat(
      [
        { role: "system", content: c.prompt },
        { role: "user", content: sample },
      ],
      null,
      {
        onDelta: (chunk) => {
          if (tryRunRef.current !== runId) return;
          full += chunk;
          setTryRun((r) => (r && r.id === c.id ? { ...r, out: full } : r));
        },
        onDone: () => {
          if (tryRunRef.current !== runId) return;
          setTryRun((r) => (r && r.id === c.id ? { ...r, running: false } : r));
        },
        onError: (message) => {
          if (tryRunRef.current !== runId) return;
          setTryRun({ id: c.id, out: full, running: false, error: message });
        },
      },
    );
  };

  // 拖拽排序（指针事件实现，不依赖 WKWebView 残缺的 HTML5 DnD）：
  // 按住把手 → document 级 mousemove 做行命中检测 → 松手落位。
  // 内置与自定义同一张行序表，组内组间都能拖
  const rowEls = useRef<Map<string, HTMLDivElement>>(new Map());
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const overRef = useRef<string | null>(null);

  const onGripDown = (e: ReactMouseEvent, id: string) => {
    e.preventDefault();
    setDragId(id);
    const onMove = (ev: MouseEvent) => {
      let hit: string | null = null;
      rowEls.current.forEach((el, key) => {
        const r = el.getBoundingClientRect();
        if (ev.clientY >= r.top && ev.clientY <= r.bottom) hit = key;
      });
      overRef.current = hit;
      setOverId(hit);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      const target = overRef.current;
      setDragId(null);
      setOverId(null);
      overRef.current = null;
      if (!target || target === id) return;
      // 落位：从原位置移除后插入目标位置，随即落盘
      patch((s) => {
        const order = shelfActionIds(s);
        const from = order.indexOf(id);
        const to = order.indexOf(target);
        if (from < 0 || to < 0) return {};
        order.splice(from, 1);
        order.splice(to, 0, id);
        return { shelfActionOrder: order };
      });
      saveNow?.();
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  /** 行标签：内置 AI 三件走 action.*（完整名），复制与两个出口走 shelf.*，
      自定义用用户起的名 */
  const label = (id: string): string => {
    const c = customById(id);
    if (c) return c.name || t("common.unnamed");
    if (id === "copy") return t("shelf.copyAll");
    if (id === "obsidian") return t("shelf.saveObsidian");
    if (id === "anki") return t("shelf.saveAnki");
    return t(`action.${id}`);
  };
  /** 行描述：自定义动作没写提示词时给出提示（空提示词在架窗里不可执行） */
  const desc = (id: string): string => {
    const c = customById(id);
    if (c) return c.prompt.trim() ? "" : t("common.promptNotSet");
    if (id === "copy") return t("actionDesc.shelfCopy");
    if (id === "obsidian") return t("actionDesc.shelfObsidian");
    if (id === "anki") return t("actionDesc.shelfAnki");
    return t(`actionDesc.${id}`);
  };

  return (
    <>
      {/* 无页级标题：左栏导航已标明页面，说明行直接开场 */}
      <p className="page-hint">{t("shelf.pageHint")}</p>

      {/* 功能关着时整页配置锁死：开关的唯一真相在「划词」页动作卡，
          这里不给第二个开关，只说明去哪开（两个开关管同一件事必然打架） */}
      {off && (
        <div className="all-off-note">
          {t("shelf.offNote")}
          <button className="text-link" onClick={() => setPage("capture")}>
            {t("shelf.offGoEnable")}
          </button>
        </div>
      )}

      <div className={off ? "shelf-off" : undefined}>
        {/* 容量：改小会立即按 FIFO 移除最早的条目，所以放配置页不放内容页 */}
        <div className="card">
          <div className="row-between">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row-title">
                {t("shelf.capacityTitle")}
                <span className="action-desc">
                  {t("shelf.capacityDesc", { min: CAP_MIN, max: CAP_MAX })}
                </span>
              </div>
            </div>
            <div className="row-ctl">
              <input
                className="cap-input"
                type="number"
                min={CAP_MIN}
                max={CAP_MAX}
                value={capValue}
                onChange={(e) => setCapDraft(e.target.value)}
                onBlur={commitCap}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
              />
              <span className="cap-unit">{t("shelf.capacityUnit")}</span>
            </div>
          </div>
        </div>

        {/* 动作行：内置 + 自定义混排一张卡，行序 = 架窗底部按钮顺序 */}
      <div className="card">
        <p className="card-hint">{t("shelf.actionsHint")}</p>
        {shelfActionIds(settings).map((id) => {
          const c = customById(id);
          return (
            <div
              key={id}
              ref={(el) => {
                if (el) rowEls.current.set(id, el);
                else rowEls.current.delete(id);
              }}
              className={`row-between sep action-row ${dragId === id ? "dragging" : ""} ${
                overId === id && dragId && dragId !== id ? "drop-target" : ""
              }`}
            >
              <div className="row-title">
                <span
                  className="grip"
                  title={t("common.dragToSort")}
                  onMouseDown={(e) => onGripDown(e, id)}
                >
                  <GripVertical size={13} strokeWidth={1.75} />
                </span>
                {label(id)}
                {c ? (
                  <span className="tag mine">{t("capture.tagMine")}</span>
                ) : (
                  isAi(id) && <span className="tag ai">AI</span>
                )}
                <span className="action-desc">{desc(id)}</span>
              </div>
              <div className="row-ctl">
                {c && (
                  <button
                    className="svc-chev"
                    title={t("shelf.editActionTitle")}
                    onClick={() => openActionModal(id)}
                  >
                    <SquarePen size={13} strokeWidth={2} />
                  </button>
                )}
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={c ? c.enabled : (settings.shelfActions ?? {})[id] !== false}
                    onChange={(e) => {
                      // 自定义动作的开关存动作对象自身（enabled），内置存 shelfActions
                      if (c) {
                        updateCustom(c.id, { enabled: e.target.checked });
                        saveNow?.();
                        return;
                      }
                      patch({
                        shelfActions: { ...(settings.shelfActions ?? {}), [id]: e.target.checked },
                      });
                      saveNow?.();
                    }}
                  />
                  <span className="knob" />
                </label>
              </div>
            </div>
          );
        })}
      </div>

      {/* 新建入口在卡外：它不是卡里的一行，混在行尾会被误读成给内置行加东西 */}
      <button
        className="act-add"
        disabled={customs.length >= CUSTOM_MAX}
        title={
          customs.length >= CUSTOM_MAX
            ? t("capture.customMax", { max: CUSTOM_MAX })
            : t("shelf.customAddTitle")
        }
        onClick={addCustom}
      >
        <Plus size={13} strokeWidth={2} />
        {t("shelf.customAdd")}
      </button>
      </div>

      {/* 编辑模态：名称 / 提示词 / 试跑 / 删除在一个面板里完成——
          写提示词 → 就地试跑 → 改，闭环不再跨两个 UI 层。
          提示词取当前编辑内容；模型服务读已落盘配置（试跑前先保存） */}
      {(() => {
        const c = actionModal ? customById(actionModal) : null;
        if (!c) return null;
        const running = tryRun?.id === c.id && tryRun.running;
        return (
          <Modal
            title={t("capture.customModalTitle", { name: c.name || t("common.unnamed") })}
            onClose={closeActionModal}
            footer={
              <>
                <button
                  className={`btn sm ${delArm ? "danger" : ""}`}
                  onClick={() => {
                    if (!delArm) {
                      setDelArm(true);
                      return;
                    }
                    removeCustom(c.id);
                  }}
                >
                  {delArm ? t("capture.confirmDelete") : t("common.delete")}
                </button>
                <button className="btn primary sm" onClick={closeActionModal}>
                  {t("common.done")}
                </button>
              </>
            }
          >
            <label className="field">
              <span>{t("shelf.customNameField")}</span>
              <input
                value={c.name}
                maxLength={8}
                placeholder={t("shelf.customNamePh")}
                onChange={(e) => updateCustom(c.id, { name: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{t("shelf.customPromptField")}</span>
              <textarea
                className="prompt-input in-field"
                spellCheck={false}
                rows={5}
                placeholder={t("shelf.customPromptPh")}
                value={c.prompt}
                onChange={(e) => updateCustom(c.id, { prompt: e.target.value })}
              />
            </label>
            <div className="try-block">
              <label className="field">
                <span>{t("shelf.customTrySampleField")}</span>
                <textarea
                  className="prompt-input in-field try-sample"
                  spellCheck={false}
                  placeholder={t("capture.trySamplePh")}
                  value={trySample[c.id] ?? ""}
                  onChange={(e) => setTrySample((m) => ({ ...m, [c.id]: e.target.value }))}
                />
              </label>
              {tryRun?.id === c.id && (tryRun.out || tryRun.error) && (
                <pre className={`act-out ${tryRun.error ? "bad" : ""}`}>
                  {tryRun.error ?? tryRun.out}
                </pre>
              )}
              <button className="btn sm" disabled={running} onClick={() => runTry(c)}>
                {running ? t("capture.generating") : t("capture.tryRun")}
              </button>
            </div>
          </Modal>
        );
      })()}
    </>
  );
}
