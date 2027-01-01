// 暂存架内容页（设置 › 暂存架 › 内容）：查看与管理架内条目。
//
// 架窗是日常入口（贴边、折叠、整批动作），这里是管理面——完整正文、逐条操作、
// 清空整架。内容落盘保存在本机（shelf.json，不上传），跨重启保留。
// 容量由「暂存架」页配置（默认 30，5–200，超出按 FIFO 移除最早）——本页只读展示
// 「共 N / M 条」，不给第二个可改入口，避免两处状态不一致。
//
// 两个刻意的设计取舍：
// - 不做拖拽排序：条目顺序 = 收集顺序（先看到什么先放进来），人为重排反而丢信息；
//   真要调顺序，删掉重加即可（低频）。序号仍保留——它与架窗、AI 提示词里的
//   【序号】一一对应。
// - 行操作悬停浮现：每行常驻复制/删除会在右侧排出一列重复按钮、抢注意力，
//   与提取面板 / 架窗的交互语言一致（默认只看内容，鼠标移上去再给操作）。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "../../shared/toast";
import { t, useLocale } from "../../shared/i18n";

interface ShelfItem {
  id: number;
  text: string;
  truncated: boolean;
  sourceApp: string;
  sourceUrl: string;
  createdAt: number;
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

/** 主窗口空间充足：日期 + 时间都显示 */
function timeOf(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
    d.getMinutes(),
  )}`;
}

export default function ShelfContentPage({
  capacity,
  enabled,
}: {
  capacity: number;
  enabled: boolean;
}) {
  useLocale(); // 界面语言变化时重渲染（文案经 t() 取词）
  const [items, setItems] = useState<ShelfItem[]>([]);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  /** 清空的二次确认态：第一次点变危险色，再点才真的清空 */
  const [clearArm, setClearArm] = useState(false);
  /** 上一次写盘是否成功：失败时提示「重启后可能丢失」，不静默 */
  const [persistOk, setPersistOk] = useState(true);
  /** 已展开的条目 id（正文默认折叠 8 行） */
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  /** 实际溢出的条目 id（测量得出）：只有这些行给「展开 / 收起」 */
  const [overflow, setOverflow] = useState<Set<number>>(new Set());
  const textRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const copiedTimer = useRef<number | undefined>(undefined);

  const reload = useCallback(() => {
    invoke<ShelfItem[]>("shelf_list")
      .then(setItems)
      .catch(() => undefined);
    invoke<boolean>("shelf_store_ok")
      .then(setPersistOk)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    reload();
    // 架内变化实时刷新（入架 / 删除 / 清空 / 关闭总开关都广播）。
    // StrictMode 双挂载防护：cleanup 先于 listen().then 时在 then 里自行解绑
    let cancelled = false;
    let un: (() => void) | null = null;
    void listen("shelf://changed", reload).then((f) => {
      if (cancelled) f();
      else un = f;
    });
    return () => {
      cancelled = true;
      un?.();
    };
  }, [reload]);

  // 页面重新可见时重拉：主窗口可能长时间挂在后台，期间架内变化事件未必被处理
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  // 测量哪些条目超出折叠高度：展开态保留标记（取消折叠后 scrollHeight 与
  // clientHeight 相等，测不出溢出），未展开的按实际高度判定
  useLayoutEffect(() => {
    const next = new Set<number>();
    textRefs.current.forEach((el, id) => {
      if (expanded.has(id) || el.scrollHeight > el.clientHeight + 1) next.add(id);
    });
    setOverflow(next);
  }, [items, expanded]);

  const toggleExpand = (id: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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

  const copyAll = () => {
    navigator.clipboard
      .writeText(items.map((i) => i.text).join("\n\n"))
      .then(() => toast(t("shelf.contentCopied")))
      .catch(() => undefined);
  };

  const remove = (id: number) => {
    invoke("shelf_remove", { id })
      .then(reload)
      .catch(() => undefined);
  };

  const clearAll = () => {
    if (!clearArm) {
      setClearArm(true);
      return;
    }
    setClearArm(false);
    invoke("shelf_clear")
      .then(reload)
      .catch(() => undefined);
  };

  return (
    <>
      {/* 无页级标题：左栏导航已标明页面，说明行直接开场 */}
      <p className="page-hint">{t("shelf.contentHint", { max: capacity })}</p>

      {/* 功能关着时内容仍保留（关闭只隐藏架窗、不删数据），所以本页照常可看可操作，
          只说明现状——不像配置页那样锁死 */}
      {!enabled && <div className="all-off-note">{t("shelf.offNoteContent")}</div>}

      <div className="card">
        <div className="shelf-content-head">
          <span className="shelf-content-count">
            {t("shelf.contentCount", { count: items.length, max: capacity })}
          </span>
          <span className="shelf-content-tools">
            <button className="btn sm" disabled={items.length === 0} onClick={copyAll}>
              {t("shelf.contentCopyAll")}
            </button>
            <button
              className={`btn sm ${clearArm ? "danger" : ""}`}
              disabled={items.length === 0}
              onClick={clearAll}
            >
              {clearArm ? t("shelf.contentConfirmClear") : t("shelf.contentClear")}
            </button>
          </span>
        </div>

        {!persistOk && <div className="shelf-content-warn">{t("shelf.persistFailed")}</div>}

        {items.length === 0 ? (
          <div className="shelf-content-empty">{t("shelf.contentEmpty")}</div>
        ) : (
          items.map((item, i) => {
            const host = hostOf(item.sourceUrl);
            const isOpen = expanded.has(item.id);
            const isOverflow = overflow.has(item.id);
            return (
              <div key={item.id} className="row-between sep shelf-content-row">
                <span className="shelf-content-idx">{i + 1}</span>
                <div className="shelf-content-body">
                  <div
                    ref={(el) => {
                      if (el) textRefs.current.set(item.id, el);
                      else textRefs.current.delete(item.id);
                    }}
                    className={`shelf-content-text${isOpen ? " open" : ""}`}
                  >
                    {item.text}
                    {item.truncated && <span className="shelf-content-trunc">…</span>}
                  </div>
                  {isOverflow && (
                    <button
                      type="button"
                      className="shelf-content-more"
                      onClick={() => toggleExpand(item.id)}
                    >
                      {isOpen ? t("shelf.contentCollapse") : t("shelf.contentExpand")}
                    </button>
                  )}
                  <div className="shelf-content-meta">
                    <span className="shelf-content-meta-text">
                      {appName(item.sourceApp)} · {timeOf(item.createdAt)}
                      {host && <> · {host}</>}
                    </span>
                    <span className="shelf-content-acts">
                      <button className="btn sm" onClick={() => copy(item)}>
                        {copiedId === item.id ? t("shelf.contentCopied") : t("shelf.contentCopy")}
                      </button>
                      <button className="btn sm" onClick={() => remove(item.id)}>
                        {t("shelf.contentRemove")}
                      </button>
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </>
  );
}
