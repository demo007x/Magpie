// 暂存架提示词页：架窗动作（内置三件 + 暂存架专属自定义动作）的 system 提示词编辑。
//
// 交互与「AI 服务 › 提示词」页完全一致（手风琴卡 + 底部保存条）：编辑框始终是
// 「当前生效内容」，内容与默认一致时不落覆盖项——恢复默认因此是删 key，而不是
// 回写一份当时的默认文本（所见即所发）。
//
// 提示词跟着功能走：架窗动作的提示词只在本页编辑，不进「AI 服务 › 提示词」（那页
// 只管内置四件）。两页共用同一套覆盖机制——都存 settings.actionPrompts。
//
// 自定义动作没有「系统默认」：提示词随动作对象存（shelfCustomActions[].prompt），
// 所以它们的卡片没有「查看系统默认 / 恢复默认」，只有编辑框。
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  SHELF_ACTION_IDS,
  defaultPrompt,
  effectivePrompt,
  type AiActionId,
} from "../../shared/actions";
import { actionLabel } from "./labels";
import type { PageProps } from "./types";
import { t, useLocale } from "../../shared/i18n";

export default function ShelfPromptsPage({
  settings,
  patch,
  save,
  saved,
  setPage,
}: PageProps & { setPage: (p: "capture") => void }) {
  useLocale(); // 界面语言变化时重渲染（文案经 t() 取词）
  // 手风琴：同时只展开一个（与提示词页同一取舍——这页的用法就是一次调一个动作）
  const [promptOpen, setPromptOpen] = useState<string | null>(null);
  const customs = settings.shelfCustomActions ?? [];
  /** 功能关着（划词页「暂存」动作）时整页锁死：提示词改了也不会被执行 */
  const off = settings.actions.shelf === false;

  const setPrompt = (id: AiActionId, value: string) => {
    patch((s) => {
      const next = { ...s.actionPrompts };
      if (value.trim() === defaultPrompt(id).trim()) delete next[id];
      else next[id] = value;
      return { actionPrompts: next };
    });
  };

  const resetPrompt = (id: AiActionId) => {
    const next = { ...settings.actionPrompts };
    delete next[id];
    patch({ actionPrompts: next });
  };

  const setCustomPrompt = (id: string, value: string) => {
    patch((s) => ({
      shelfCustomActions: (s.shelfCustomActions ?? []).map((c) =>
        c.id === id ? { ...c, prompt: value } : c,
      ),
    }));
  };

  return (
    <>
      {/* 无页级标题：左栏导航已标明页面，说明行直接开场 */}
      <p className="page-hint">{t("shelf.promptsHint")}</p>

      {off && (
        <div className="all-off-note">
          {t("shelf.offNote")}
          <button className="text-link" onClick={() => setPage("capture")}>
            {t("shelf.offGoEnable")}
          </button>
        </div>
      )}

      <div className={off ? "shelf-off" : undefined}>
      {SHELF_ACTION_IDS.map((raw) => {
        const id = raw as AiActionId;
        const custom = Boolean(settings.actionPrompts[id]?.trim());
        const open = promptOpen === id;
        return (
          <div className="card" key={id}>
            <div className="prompt-head" onClick={() => setPromptOpen(open ? null : id)}>
              <div className="row-title">
                {actionLabel(id)}
                <span className="tag ai">AI</span>
                <span className="action-desc">
                  {custom ? t("prompts.customized") : t("prompts.usingDefault")}
                </span>
              </div>
              {/* 不持 onClick：点把手冒泡到卡片头统一切换，避免双重 toggle */}
              <button
                className={`svc-chev ${open ? "open" : ""}`}
                title={open ? t("common.collapse") : t("common.expandEdit")}
              >
                <ChevronDown size={13} strokeWidth={2} />
              </button>
            </div>
            <div className={`svc-body ${open ? "open" : ""}`}>
              <div>
                <textarea
                  className="prompt-input"
                  spellCheck={false}
                  value={effectivePrompt(id, settings.actionPrompts)}
                  onChange={(e) => setPrompt(id, e.target.value)}
                />
                <div className="prompt-foot">
                  {/* 内置默认不常驻展示，但必须按需可查：批处理提示词约定「【序号】」与
                      「（来源：…）」行的语义，改坏格式后看不到原版就查不出原因 */}
                  <details className="prompt-src">
                    <summary>{t("prompts.viewDefault")}</summary>
                    <pre className="prompt-default">{defaultPrompt(id)}</pre>
                  </details>
                  <button
                    className="btn sm"
                    disabled={!custom}
                    title={t("prompts.resetTitle")}
                    onClick={() => resetPrompt(id)}
                  >
                    {t("common.resetDefault")}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })}

      {/* 自定义动作：提示词随动作对象存，没有「系统默认」可回落，
          因此不显示「查看系统默认 / 恢复默认」——在动作行的编辑模态里也能改同一份 */}
      {customs.map((c) => {
        const open = promptOpen === c.id;
        return (
          <div className="card" key={c.id}>
            <div className="prompt-head" onClick={() => setPromptOpen(open ? null : c.id)}>
              <div className="row-title">
                {c.name || t("common.unnamed")}
                <span className="tag mine">{t("capture.tagMine")}</span>
                <span className="action-desc">
                  {c.prompt.trim() ? t("shelf.customTag") : t("common.promptNotSet")}
                </span>
              </div>
              <button
                className={`svc-chev ${open ? "open" : ""}`}
                title={open ? t("common.collapse") : t("common.expandEdit")}
              >
                <ChevronDown size={13} strokeWidth={2} />
              </button>
            </div>
            <div className={`svc-body ${open ? "open" : ""}`}>
              <div>
                <textarea
                  className="prompt-input"
                  spellCheck={false}
                  placeholder={t("shelf.customPromptPh")}
                  value={c.prompt}
                  onChange={(e) => setCustomPrompt(c.id, e.target.value)}
                />
              </div>
            </div>
          </div>
        );
      })}

      <div className="save-bar">
        <button className="btn primary" onClick={save}>
          {saved ? t("common.saved") : t("common.saveChanges")}
        </button>
      </div>
      </div>
    </>
  );
}
