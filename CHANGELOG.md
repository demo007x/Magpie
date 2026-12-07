# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
<!-- 本文件仅在发版时依据 docs/release/release-vX.Y.Z.md 的已勾选条目生成版本节，开发阶段勿改 -->

## [0.2.2] - 2026-12-07

### Fixed

- The app now works on macOS 13.3 and earlier (including Intel Macs): the floating bar and OCR result window never appeared there because a regex in the page scripts used syntax that older WebViews cannot parse, taking down the whole interface even though permissions were granted and capture itself ran fine. Extracted verification codes and phone numbers behave exactly as before on current macOS.
- The floating bar and OCR window no longer occasionally fail to appear on Windows: after a while (more likely in long sessions) the capsule could exist without ever becoming visible — logs showed the whole chain working, yet nothing rendered on screen. The show path now explicitly re-asserts the topmost layer, so the capsule and result window always land on top (community fix, PR #36).

## [0.2.1] - 2026-11-27

### Added

- Global shortcuts can be cleared individually: the five vision shortcuts (capture text, translate, explain, summarize, and capture from an image file) each gain a "Clear" option, so a conflicting combo can be freed without touching the rest. Cleared entries show "Not set"; tray menu items keep working without a shortcut, and re-recording or "Reset" restores the default.
- Tables found in screenshots keep their Markdown: recognized text and the source extracted for translate / explain / summarize now carry tables as Markdown instead of run-together tab-separated text, with ragged separator rows corrected automatically. The result window renders them as a real table (with an "Edit source" toggle for the raw text), and copying or saving to Obsidian produces table-ready Markdown.
- Vision results saved to Obsidian / Anki / calendar now carry the web source link, closing the gap with text selection: framing a screenshot remembers the frontmost app and traces back to the page URL when saving. Links appear only when the shot came from a web page, matching selection behavior; image files and re-recognition from pinned screenshots carry none.
- Math formulas render in the result window: LaTeX ($…$ inline, $$…$$ on its own line) in recognized text and AI results is typeset with KaTeX, fully offline, instead of showing raw source. Recognitions containing formulas or tables render by default ("Edit source" switches back to the LaTeX text), copying yields the LaTeX source for Word / Markdown / Anki, saved Anki cards render through Anki's own MathJax, and plain prices such as "$5" are never mistaken for math.
- A proper answer when nothing is recognized: when the model reports no text in the frame, Magpie no longer shows those words as if they were the result. It automatically retries with on-device recognition, and only when both fail does the result window show "No text recognized, try a sharper image" with a working Retry button. The retry button also fixes vision failures that previously did nothing when clicked.
- The divider between the source and result panes is draggable: hold the line below the source text and drag to rebalance the two panes (the window keeps its size, only the split moves), with the line tinting on hover as the drag affordance. The dragged height stays for the session, and the chevron or a double-click returns to the folded / expanded presets.

### Changed

- Settings copy tightened (English and Chinese): the vision page intro is down to one sentence, and the dictionary page explains routing rules once at the top while dropping developer-speak ("Aictionary client") and the outdated "changes apply after saving" (library files are probed as soon as they are picked). Source attribution keeps its CC BY-SA credit.
- Status lines in Settings speak with color: errors and warnings turn amber (Anki disconnected, dictionary file lost or unreadable), confirmations turn green (connected, library ready), and not-yet-configured states use a heavier ink with no color at all. Red stays reserved for destructive actions, and the new warning color ships in light and dark themes.

### Fixed

- Recording a new shortcut on macOS never accepted the Alt combos the defaults use: the recorder identified the pressed key by its typed character, and holding Option turns letters into special characters (⌥S types "ß", ⌥E is a dead key), so every Alt+letter press was silently dropped and only Reset / Clear did anything. Keys are now identified by their physical key, so ⌥/⌃/⇧/⌘ combined with letters, digits and F-keys all record properly.

## [0.2.0] - 2026-11-22

### Added

- In-app auto-update: new versions are announced in-app with the release notes embedded, and updating downloads, installs and restarts without a trip to GitHub; macOS permissions (accessibility, input monitoring, screen recording) survive the update. Background checks run hourly (24-hour throttle) with an on/off switch in Settings, and the tray menu gains "Check for updates".
- Vision actions can be delegated to your own model: per-action switches (Recognize text / Translate / Explain / Summarize) let the model read the screenshot directly instead of on-device recognition first, streaming results into the result window. Falls back to on-device recognition automatically when no model service is configured or the request fails.
- Offline dictionary: selecting an English word shows definitions, usage notes, bilingual examples, phonetics and etymology in milliseconds — fully offline, no API key, no model quota. Chinese selections automatically use the Chinese-English library (CC-CEDICT). Libraries are user-provided; Magpie reads them without ever writing or bundling them.
- Dictionary settings page: library status at a glance, file pickers for each direction, per-action switches, and source attribution (open-dictionary / CC-CEDICT, CC BY-SA 4.0).
- Windows compatibility capture: apps that never expose selected text (self-drawn editors like Zed) can be allowlisted per app in Settings; Magpie presses a copy key on your behalf and restores the clipboard right after. Off by default with an empty allowlist, and the trade-offs are spelled out in the UI.
- Open file locations: a selection that is a single path gains an "Open location" action — folders open, documents open with their default app, executables are only revealed in File Explorer, never launched; WSL paths (`\\wsl.localhost\…`) are supported.
- Anki onboarding: the first connection offers to create the companion deck and note types; the default deck and note type are picked from live lists fetched from Anki, so a connected Anki always yields a working Anki action.
- Selection assistant key: optionally require holding a modifier key while dragging before the capsule pops — for people who don't want a popup on every selection. The key is recorded in the Shortcuts page.
- QR decoding in screenshot capture: a dedicated "QR" action decodes the framed region without OCR noise, and capture results automatically list decoded codes alongside recognized text — URLs open or copy (never auto-opened), Wi-Fi passwords copy in one click. Decoding is fully on-device with a scale ladder for small codes.
- Embedded tutorials in the Anki, dictionary, selection and vision settings pages — bilingual, offline, with a link to the full guide on the website.
- Handoff actions (open link, search, email, calendar, map, open location) dismiss the capsule automatically on success; failures keep it on screen with the reason.

### Changed
- Settings navigation: Translate and Search moved under "Selection"; AI Services keeps Model, Prompts and Read Aloud.

### Fixed
- Selecting text inside remote-control clients and virtual machines (Sunlogin, ToDesk, TeamViewer, Microsoft RDP, RustDesk, AnyDesk, VMware, Parallels, VirtualBox, UTM…) no longer injects keystrokes into the remote machine.
- Some apps never produced a capsule: UIA parent chains keep searching across container boundaries instead of giving up, with miss-attribution logging for the remaining cases.
- Compatibility capture no longer pops a stale capsule when dragging scrollbars, and now captures correctly when the copied word matches what was already in the clipboard; the injected keys also wait for the target app to have focus.
- The About page now shows the "up to date" result and check time (the state string mismatch kept it silent before).
- Dictionary attribution now credits open-dictionary as the data source (Aictionary is a client, not the source).
- One-shot results (machine translation) open at the top of the result window instead of scrolled to the end; AI streaming still follows the bottom.
- "Add to calendar" feedback in the Extract panel is now visible as a toast (it previously went to the capsule's inline slot, which the panel doesn't render).

## [0.1.23] - 2026-11-17

### Added

- Save to Anki, in one click: an Anki action appears on the capsule and in the result window once a local Anki with the AnkiConnect add-on is detected. The card's front is the selected text; clipping from the result window stores the latest action's result (translation / explanation / summary) on the back, and cards are tagged by day (magpie + date) with source, link and date attached.
- Cards go into the Magpie deck with Word / Content note types chosen automatically by selection length — a word or phrase lands on a large, centered word card, longer text on a content card with line breaks. The capsule's chevron lets you pick the card type yourself.
- One-click setup on the Anki settings page: after the connection is detected, a single button creates the Magpie deck (with two sub-decks) and both companion note types with factory styling. Decks and templates that already exist are skipped, your own content is never touched, and custom note types fall back intelligently; existing installations get the companion card styles upgraded silently on the next connection check.
- AI results saved to Anki render as markdown — bold, lists and code blocks display properly instead of raw symbols — exactly as they do in the result window; machine translations are stored as plain text. Duplicate cards are detected with a clear message, and Anki must be running (a failed save tells you so).

### Changed

- The settings window opens with a new layout: the brand sits on a single line (icon + name) and the four top-level groups — Capture, AI services, Save to and Settings — are centered in a macOS-style segmented control with a floating white card marking the active group. Two groups were renamed: "AI 能力" → "AI services", "应用" → "Settings".
- Settings pages drop their page and section headings — the sidebar already names the page and row titles describe themselves — so every page opens straight onto its content. Cards are softened (12 px radius, subtle lift), and the About page is now a brand card: larger icon, the positioning line "An immersive, customizable AI selection tool", slogan and version.
- Two pages return to the sidebar as their own entries: Permissions (授权 — Accessibility, Input Monitoring, Screen Recording and the capture health check) sits above General on macOS, and Blocked apps (禁用应用, renamed from the blacklist) follows Shortcuts in the Capture group.
- Smart start page: the app opens on the Model page until a model service is configured — guiding the one setup the product requires — and on Capture afterwards. Wherever you navigate, your own choice always wins.
- Tray menu tidied: "Home" and "Settings" merge into a single "Open Magpie" that follows the smart start page; "Capture from Finder Image" is renamed "Capture from Image File…" (图片取字, pairing with 识图取字); "Quit" becomes "Quit Magpie".
- Help text now lives where the setting is: the Capture page's intro is split into hint lines inside the action card (how reordering and toggles work) and the info-extraction card (when those actions appear), and the Translate page's six-sentence intro is tightened to the facts you can't see on screen — what Default is for, what dragging changes, and that changes need Save.

### Fixed

- The floating capsule could take seconds to dismiss in apps where selection queries keep failing (Electron-based apps such as ZCode): each failed gesture blocked the pipeline for 5+ seconds, so clicking elsewhere or pressing Esc queued behind it. Dismissal is now immediate, with normal selection behaviour and success rates unchanged.

## [0.1.22] - 2026-11-11

### Added

- Read aloud with a local voice pack: download it once in Settings › Read aloud (about 410 MB) and everything reads offline; voices can be auditioned inline, with separate defaults for Chinese and English (macOS, Windows x64). Turning the feature off removes the pack.
- A 朗读 / Read aloud action on the capsule and a speaker button in the result window read the selected text or result in its language; tap again to stop.
- Long text is read in seamless chunks, starting within seconds; stop instantly by tapping again, switching actions, or closing the window.
- Read-aloud speed presets (Slow / Normal / Fast) apply to every entry point, and switching speed never replays audio from another speed.

## [0.1.21] - 2026-11-07

### Added

- The interface now speaks both Chinese and English: every piece of user-visible text — settings pages, the floating bar, the action capsule, the result window, the tray menu and toasts — is available in either language. It follows the system language by default (Chinese system → Chinese interface, anything else → English), and can be switched manually in Settings › General (跟随系统 / 中文 / English). The switch takes effect immediately and the choice survives restarts.

### Changed

- The four built-in AI prompts (translate / explain / summarize / smart extract) now come in both languages: the prompt page shows, edits and restores the version matching the interface language. Your own custom prompts are never touched by a language switch.
- AI actions now answer in the interface language: translate / explain / summarize produce Chinese on a Chinese interface and English on an English one, and translation picks the other language when the source text is already the target one. Machine-translation services follow the same rule instead of guessing from the text. The prompts in Settings show this as a `{lang}` placeholder, so what you see is exactly what gets sent.

## [0.1.20] - 2026-11-05

### Added

- Screen capture reworked into an in-app "action capsule" flow: triggering 识图取字 or the OCR translate/explain/summarize shortcuts dims the screen instantly, dragging draws the selection with a blue border, and releasing captures it silently — no system-capture flash. The four actions (Recognize Text / Translate / Explain / Summarize) appear as a capsule at the selection's bottom-right and recognition runs only after you pick one; the selection can be dragged with the capsule following (actions re-capture the new area), and clicking outside the selection or an accidental tiny drag cancels and cleans up. The translate/explain/summarize shortcuts skip the capsule and run right after release, and the main window stays hidden throughout.
- The capture selection can be resized from its edges and corners: an 8 px grab zone around the border shows a resize cursor, dragging resizes with the opposite edge anchored (8 px minimum, clamped to the screen), and the capsule follows while actions capture the resized area.

### Changed

- The 识图取字 shortcut description in Settings now reads "Select any area of the screen, pick an action, then recognize", matching the new flow.
- The result window's original-text area now uses neutral highlight colours: text selection and the hover hint are a faint ink/paper tint with no blue-purple hue in either theme; selecting and correcting the original text work exactly as before.

### Fixed

- On multi-monitor setups the result window no longer lands on the wrong screen or gets cut in half at a screen edge: it now opens on the screen where the action happened and is clamped to that screen's visible area, with remembered positions tied to their screen.

## [0.1.19] - 2026-10-27

### Fixed

- Fixed two floating-bar actions keeping the pressed highlight at the same time after sweeping quickly across them: only the action under the cursor lights up now, even when menus open and close mid-sweep.

## [0.1.18] - 2026-10-27

### Added

- Context-aware "提取信息": with a model service configured, dates and places are understood by the AI in context (date ranges, bare times, event titles) and "日历" pre-fills the system calendar from the result; it falls back to the built-in recognizers when the AI finds nothing. A "智能提取" switch turns the AI step off, and the prompt is editable with a one-click reset.
- Calendar events now carry the source page link, the selected text as notes, and any e-mail addresses as invitees.
- Feedback channel under Settings › About and in the tray menu: a Feishu form, a GitHub Issue link, and a "复制日志" button that copies the run log. The `magpie://feedback` link opens this page from any web page.
- Every build now keeps a size-capped run log on disk.
- Dark mode got a finished look: clean opaque panels with no edge lines, lifted by shadow alone, with tighter padding and layout matching the design.

### Changed

- A floating-bar submenu closes shortly after the pointer leaves its own action and menu card, so it no longer hangs over unrelated actions; resting on the parent action or picking inside the menu keeps it open. Same on macOS and Windows.
- The app starts in the menu bar / tray without opening its main window.
- Pinned screenshots float as cards with a soft shadow.
- Floating cards have no outlines in either theme; the floating bar also drops its window shadow.
- Hover across floating-bar popups is a solid brand-colour fill with white text, matching the result window.
- On Windows the floating bar, popups and result window regained a soft shadow for a floating feel.
- Settings descriptions were shortened throughout so each reads in one pass; the 快捷键 page fits each description on one line.

### Fixed

- The result window's "更多" pills and their chips now highlight on hover without first clicking the window.
- Pinned screenshots are pixel-sharp: three separate causes of softness were removed, and scroll-zoom snaps back to 100% when close to it.
- "钉图" works repeatedly for the same result and several pins can stay open at once.
- Region OCR no longer fails with "未检测到文字" after fast captures: when recognition comes back empty, the app quietly re-captures the same region (frame settled, no overlay) and tries once more before giving up.
- No more ghost frames in dark mode when popups close or move.
- "复制验证码" no longer appears for arbitrary digit runs in long text, nor for fragments of dates, times or #numbers.

## [0.1.17] - 2026-10-22

### Fixed

- Fixed clicking an option in the result window's ⌄ submenus (search engines, translation services, Obsidian targets) doing nothing: the click-outside dismiss swallowed the press before it could reach the option. Picking an option now runs its action and closes the menu.

## [0.1.16] - 2026-10-22

### Added

- Seven new machine-translation providers beyond Baidu, DeepL and AI translation: Google Translate, Microsoft Translator (Azure), Youdao, Tencent Cloud MT, Alibaba Cloud MT, Volcengine Translate and Caiyun Xiaoyi. Each is added on the Translate settings page via "添加服务" — pick the provider, fill its credentials, done; it then shows up in the floating bar menu and the result window like the built-ins. A provider can be paused anytime without deleting its configuration (handy when a monthly quota runs out), and existing Baidu/DeepL credentials migrate automatically — no re-entry needed.
- Model-service setup now starts from a preset list — DeepSeek, Doubao, Zhipu, Kimi, Qwen, Xiaomi MiMo, SiliconFlow, OpenAI, xAI and OpenRouter — that fills in the name, service address and API form automatically: paste the key and confirm the model name. The OpenAI Responses API is now supported as a service form alongside Chat Completions, switchable on every service card. A custom entry keeps the fill-everything path for anything else.

### Changed

- Secondary menus now open on hover: resting the pointer on an action with a chevron — in the floating bar, in the overflow panel's rows, or in the result window's action row — expands its menu without a click. Sweeping past other actions while a menu is open switches instantly, clicks keep working exactly as before, and the menu tucks itself away shortly after the pointer leaves.
- The result window's action row stays on a single line at narrow widths: actions that no longer fit collapse into a "更多" button at the end of the row, opening as a floating stack of pills above the row's end. Pills with options (translate service, search engine, Obsidian target) expand a horizontal chip row beside them; the stack's size never changes with its submenu.
- The floating bar's overflow panel rows now point before they pop: a row with a side submenu shows a › chevron toward where the submenu will open (‹ when mirrored at the screen's right edge), and Obsidian's three targets (笔记/任务/卡片) open as a horizontal chip row beside their row.
- The result window's floating menus (⌄ submenus, the overflow pill stack and its row-side chip rows) render as inverted pills — ink fill with light text in the light theme and the inverse in the dark theme — so they stay clearly separated from the result text they temporarily cover; hovering lights a chip up in the brand indigo.
- The "更多" button at the end of the result window's action row now expands its overflow menu the moment the pointer rests on it, instead of after a short hover delay.
- Result-window submenus now open and close more smoothly: a menu appears in one motion instead of popping in item by item, and it fades out briefly when dismissed or switched to another instead of vanishing. Menus still close instantly when an action runs.
- The 划词 (actions) settings page now saves automatically: action toggles, drag-reordering and custom-action edits persist the moment they happen — the page-level "保存更改" button is gone. Other pages keep their save button.

### Fixed

- Fixed text selection inside web-page tables not summoning the floating bar, on drag or double-click: a drag that starts on a table row now counts when it really produces a text selection, while dragging rows or list items themselves still doesn't.
- The floating bar no longer shows an action whose backing services are all disabled: the Translate action disappears when every translation service is toggled off, Search disappears when every engine is off, and the AI actions (解释/总结 and custom ones) hide while the default model service is missing its key or model. The result window's action row follows the same rules.
- Fixed clicking 钉图 (pin to screen) in the result window freezing the whole app on Windows: every window stopped responding — dragging included — and the pinned image never appeared. The pin window now shows up right away and the rest of the app keeps working while it loads.
- Fixed the floating bar and its popup cards showing as sharp-cornered rectangles on Windows machines where the system does not round borderless windows (for example Windows on ARM): the cards draw on a transparent background again, so their rounded corners render on every Windows form factor.
- Fixed the result window keeping an opaque, square-cornered backdrop during and after resize drags: the window background stays fully transparent at all times now, so no rectangle ever appears around the card — at the cost of a brief see-through edge while the window is being stretched.
- Fixed the OCR/selection result window clipping the translation to a sliver when the service menu was opened while the result was still streaming: the result area always returns to the full window height once the menu closes.
- Fixed custom AI actions losing typed characters or saving an older prompt than what was on screen: rapid typing and Chinese IME composition no longer silently drop edits. The same hardening covers model-service fields, prompt overrides, search engines and translation credentials.

## [0.1.15] - 2026-10-17

- Windows: the main window no longer stays on "Loading…" forever. App windows are now created only after all shared state is ready, so very early settings requests (WebView2 can serve pages faster than the backend finishes startup) can no longer fail; the settings page also retries a failed load instead of swallowing it.
- Windows 11: quickly dragging the result window larger no longer flashes a see-through white area while the new region catches up — the uncovered area now shows the card background immediately, following the light/dark theme.

## [0.1.14] - 2026-10-15

### Added

- **Windows release**: Magpie now publishes Windows x64 installers (NSIS setup.exe and MSI) — Windows 10+ (x64). Selection capture runs on UI Automation (WH_MOUSE_LL hook): no system-permission prompts, no clipboard use; apps running as administrator are excluded by the UIPI boundary. OCR capture is a snap-overlay flow with on-device Windows.Media.Ocr — the same helper-subprocess isolation as macOS, so a recognition crash never takes the app down.
- Windows floating bar adopts the one-card-per-window layout: the capsule, the overflow panel and the submenus are each a native top-level card with its own DWM shadow and rounded corners (Win11), with real gaps between cards. Clicks in the gaps fall through to the app underneath instead of being swallowed by an invisible zone.
- Per-provider thinking-mode toggle (off by default) in model services. The thinking parameter of each vendor (DeepSeek, Zhipu, Doubao, Qwen/DashScope, SiliconFlow, OpenAI, xAI, OpenRouter) is injected based on the service URL; unknown endpoints are left untouched so they keep working unchanged.
- **Update notifications are clickable**: the new-version toast now opens the release's download page in your browser when clicked, then dismisses itself. Link toasts stay for 8 seconds (twice the usual) so there's time to reach for them; hover lifts the card and tints it with the accent color as a click affordance.

### Changed

- Removed hover tooltips across the floating bar, its panels and the result window: the native tooltips flashed distractingly during quick actions. Icon-only buttons keep accessible labels (aria-label) instead.
- Fresh installs no longer preset app-blacklist entries (1Password / Passwords); the blacklist starts empty on every platform.
- Using a translate service whose credentials are not configured yet now shows a clear hint about what to set up (default model for AI translation, APPID and key for Baidu, key for DeepL) instead of surfacing the upstream API error.

### Fixed

- Clicking links in the result window (e.g. URLs inside a translated text) now opens them in the system browser instead of navigating the result window away to the third-party page.

## [0.1.13] - 2026-10-12

### Changed

- 「存入 Obsidian」action renamed to「Obsidian」.

### Fixed

- Dragging a tab or any control (toolbar, bookmarks, file tree, list rows) no longer pops the capsule with a leftover selection.
- Text selection in webview panels (VSCode AI sidebar, markdown preview) is captured reliably again.
- Dragging the result window's resize handle no longer crashes the app.
- The ⌘C compatibility fallback no longer destroys clipboard images (e.g. paste-screenshots).
- Turning every action off no longer pops an empty capsule.

## [0.1.12] - 2026-10-09

### Added

- **Finder image-pick OCR (访达选图取字)**: a new tray item and a global hotkey (⌥F by default) let you pick an image file — photos received in chats, screenshots saved earlier — and recognize its text through the same on-device pipeline as screen OCR. Results land in the same panel, so copy, translate, explain, summarize and pinning all work; a temp copy is pinned instead of your original file.

- The tray menu gains a GitHub repository entry.

### Fixed

- **A class of gestures no longer misfire as text selection.** Each of these ran the full capture pipeline and ended up capturing unrelated content, because the gesture is shape-identical to drag-selection and the ⌘C fallback grabbed whatever the app put on the clipboard:

  - selecting a URL like `http://localhost:4173` in a terminal offered "copy verification code" — the port digits — instead of "open link";
  - dragging the scrollbar or the file tree in VSCode popped the capsule with the line under the cursor (an empty-selection ⌘C copies the current line);
  - dragging or double-clicking files in Finder popped the capsule with the file name.

  Each case is now intercepted before the capture chain runs; normal selection everywhere is unaffected.

## [0.1.11] - 2026-10-07

### Added

- **Launch at login**: a new 启动 section in the general settings page toggles automatic launch at login (LaunchAgent-based, applied immediately and persisted). The settings page hosting it was also reorganized: 外观 is now 通用 and holds theme, launch, Dock-icon visibility (moved out of the About page) and the result-window size presets; the About page now focuses on version info and update checks. Nav labels were unified (模型 / 提示词 / 搜索 / 黑名单).

### Changed

- **Result window presets redesigned into two orientations × two sizes**: 紧凑·横 560×320, 紧凑·竖 400×560, 宽敞·横 560×480, and 宽敞·竖 480×800 (height at the maximum) — replacing v0.1.9's four all-landscape presets so portrait reading (Q&A, chat-style flows, long summaries) and landscape reading each get a compact and a roomy option. Picking one applies to the open result window immediately and persists as the remembered size; dragging still works and simply stops highlighting a preset once the size diverges.

### Fixed

- **First OCR after a macOS update could block for ~14 seconds**: macOS 26+ ships Chinese recognition models as on-demand assets — the first Chinese recognition after a system update stalls waiting for the model download (measured 13.9s at 16% CPU, i.e. pure network wait), after which recognition is system-cached and fast. The app now runs a tiny built-in Chinese-text OCR in the background at startup, absorbing the model load outside any interactive flow; on older macOS versions where models are built in, the warm-up is a sub-second no-op.

## [0.1.9] - 2026-10-03

### Added

- **Save to Obsidian**: a new 存入 Obsidian action appends the selection into your vault, with three targets under its ⌄ menu — **笔记** (the daily note, via the excerpt template), **任务** (a checkbox line written to the task file, or the daily note when unset; a date recognized in the selection fills the `{due}` field, and `{dueTag}` collapses to nothing when there is none), and **卡片** (one file per card in the cards folder, named after the selection's first line, ≤20 chars). A dedicated Obsidian settings page hosts the integration: pick a vault folder once, optionally a subfolder and filename format for daily notes (compatible with the Obsidian Daily Notes plugin), plus editable excerpt/task/card templates with `{time}` / `{source}` / `{text}` / `{date}` / `{due}` / `{dueTag}` placeholders — the action then appends a markdown blockquote (multi-line selections keep their line structure) to the daily note, creating the file and folder on first use. Appears on the capsule and in the result window once a vault is configured (the result window prefers the AI answer over the raw text when one is present), and can be toggled per-action in settings. Entirely local file writes — no plugin, no network.

- **Result window size presets**: the general settings page gains a 结果窗口 section with four default sizes for the result window — 紧凑 420×340 (the out-of-box default), 标准 560×420, 宽敞 560×640, and 长文 560×800 (the maximum, suited to long summaries and OCR transcripts). Picking one applies to the open result window immediately and persists as the remembered size; dragging the window's resize handles still works and simply stops highlighting a preset once the size diverges.

### Changed

- **Model providers collapse into summary cards**: each provider on the 模型服务 page was a permanently expanded form — with several providers the page became a wall of inputs. Providers now render as collapsed cards (name + model + a 默认 badge) in the same accordion style as the Prompt page; the edit fields and the default/delete controls expand on click, one card at a time, and a freshly added provider opens immediately for editing.
- **Settings sidebar renamed for consistency**: nav labels mixed styles (模型服务 / Prompt 设置 / 禁用应用 …). They now use the shortest consistent nouns — 模型, 提示词, 搜索, 黑名单 (matching the README's 应用黑名单 wording) — with brand names kept as-is (Obsidian); page headings keep their full descriptive names while "Prompt 设置" also became 提示词 to match its nav entry.
- **Overflow actions open as an anchored menu**: the ⌃N overflow panel was a detached card built from the same capsule chrome — side by side, the two read as equal sibling toolbars rather than a tool and what it expanded. It is now a vertical menu: darker background one step below the capsule, hairline border, full-width rows with the channel switch (⌄) pinned to each row's end, capped height with internal scrolling, and the ⌃N trigger stays lit while open. The channel/engine flyout now springs from the row's side (flipping left against the screen edge) instead of cascading below the panel.

### Fixed

- **Capsule clipped on the right when an entity action appeared**: date/place detection is deliberately deferred a few dozen milliseconds so the capsule pops instantly and context actions (加入日历 / 打开地图 / …) pop in as they resolve — but the window was only sized at first show, so a late-arriving context button widened the bar past the window edge, visually cutting off the last action and the overflow trigger (intermittent, only for selections containing entities). Entity results are now layout dependencies: the window re-measures and grows the moment they land.
- **Capsule could land underneath the Dock**: edge clamping used the full display frame, so selecting text near the screen edge (with the Dock on the right) pushed the capsule partly under the Dock — which is always on top and unclickable — leaving trailing actions unreachable. Clamping now uses the screen's visible frame (excluding the menu bar and the Dock), for the capsule, the drag paths, and the OCR window alike.
- **Crash when selecting text inside Magpie's own windows**: with the caret in a main-window input, a selection gesture crashed the app. The capture thread's accessibility query walked into the focused WKWebView's accessibility tree, and WebKit intentionally aborts when that main-thread-only API is touched from a background thread (EXC_BREAKPOINT). The existing own-process filter ran only after the query — too late. Detection now bails out before any AX query when the focused application is Magpie itself (this also skips the Safari fallback and the compatibility-mode ⌘C, which made no sense for own windows). Follow-up hardening: focus can flip to Magpie mid-query (e.g. the user clicks the capsule while the compatibility-mode fallback is still polling, ~750ms), so the ownership check now sits on the AX element handle itself — right before any subtree walk or the cursor-position lookup — closing the check-to-query race window entirely.
- **Save to Obsidian failed silently when unconfigured**: the capsule showed 存入 Obsidian even without a vault (only the result window filtered it), and its "not configured" feedback was a button-label flash inside the overflow panel — which the click itself closed first, so nothing was ever seen. The action now appears on the capsule only once a vault is configured (matching the settings page), and its outcomes (saved / failed / not configured) surface as global toasts that survive the panel closing.

## [0.1.8] - 2026-09-25

### Changed

- **Floating surfaces visual refresh**: the floating bar and result window now carry the native macOS window shadow (replacing in-webview CSS shadows that were capped by the window bleed), a 0.5px hairline border — the system hairline spec, half the previous weight — with tuned contrast for light/dark, and action separators with a dedicated color that render continuously instead of occasionally breaking or fading.
- **Context actions lead the capsule**: 提取信息 and single-entity actions (加入日历 / 复制验证码 / …) now appear at the front of the capsule as an additive dynamic layer — they no longer consume the configured capsule slot count, push resident actions into the overflow, or hide 搜索. A full 8-slot capsule shows 9 buttons when the selection matches an entity, and the context button is always the first, most relevant click.
- **Default blocklist slimmed**: the out-of-the-box 禁用应用 list is now just 1Password / Passwords — Terminal and iTerm are no longer preset. Existing settings files are unaffected (stored values always win over code defaults).

### Fixed

- **Capsule hover needed a first click**: the floating bar and result windows are non-activating (never-key) windows — macOS doesn't deliver mouse-moved events to them, and WebKit only renders :hover for active pages, so action hover did nothing until some click woke things up. Fixed by feeding the global mouse position from the existing event tap to the frontends (only while the capsule or result window is visible, ~60 Hz) and synthesizing hover on the action under the cursor, in both the capsule and the result-window footer — feedback the moment the cursor arrives, no click, no focus.
- **Capsule hairline rendered unevenly**: window positions are now snapped to the physical pixel grid, so the 0.5px hairline lands crisply on every edge — previously the top and bottom edges could mismatch (one crisp, one blurred) depending on where the capsule popped.

## [0.1.7] - 2026-09-25

### Added

- **Scene exit actions: Add to Calendar & Open in Maps** — select a sentence with a date ("周四下午3点开会") and a calendar button appears on the capsule, prefilling a new event in the system Calendar; select a place ("国贸B座" / "北京天安门") and a maps button opens the native Maps app. Dates use Apple's NSDataDetector (offline, deterministic, handles Chinese relative dates); places use Apple's NaturalLanguage named-entity recognition (`NLTagger` placeName, offline on-device) — precision-first: junk like bare type words ("校区/园区") and sentence fragments are never surfaced, and missed detections simply mean no button. Both live in the existing entity-extraction framework (single entity → direct capsule button; multiple → the extract panel with per-row actions) and can be toggled per-action in settings. Zero AI APIs, zero external services, zero new permissions.
- **Custom action icons**: pick a lucide icon (36 presets in 5 groups) when creating or editing a custom action, so your own actions no longer all share the sparkle. The choice shows on the capsule, the overflow panel, and the OCR result window; unset falls back to the default. Stored as the icon name in settings — older configs without the field keep working.

### Changed

- **Custom action editing moves into a dialog**: the settings list row no longer expands inline — a pencil button opens a dialog containing the name, prompt, icon picker (grouped), the try-run panel, and delete with an inline confirm step. Writing a prompt, testing it, and tweaking it now happens in one place instead of jumping between the row and a separate dialog.
- **Adaptive selection debounce**: drag-selection now waits only 30ms before the accessibility query (the selection is already final on mouse-up), while double/triple-click keeps the configurable 200ms wait (the app computes the selection after mouse-up). Perceived capsule latency drops from ~250ms to ~80ms on drag.
- **Capsule placement**: the floating bar now always appears centered above the mouse cursor (16px card gap, flipping below near the screen top), replacing both the old bottom-right anchoring and an experimental selection-anchored variant — Chromium/Electron apps don't expose selection geometry, so one consistent anchor won out (ADR-06).
- **OCR source text typography**: the recognized-source area now shares the result area's reading metrics (13px / 1.8 line height / letter spacing) in a neutral gray-blue, with a left quote bar marking it as source and a faint hover tint hinting that the text is editable in place; the collapsed three-line fold height was re-derived for the new metrics.

### Fixed

- **Range-fallback text capture never worked**: the AXValue type constant for `CFRange` was wrong (3 = CGRect instead of 4), so the "AXSelectedTextRange + AXStringForRange" fallback (needed by WeChat and other Qt-drawn text views) silently failed on every attempt and slid into clipboard compatibility mode. Now functional.
- **Result-window title ignored the running action**: a 识图总结 (⌃⇧D) session showed the generic 识图取字 title. The title (and icon) now follows the current action — 识图翻译 / 识图解释 / 识图总结 — while pure text recognition keeps 识图取字.
- **Dev-only double event handling**: event listeners registered in the React effect could leak across StrictMode remounts (cleanup ran before `listen()` resolved), making every selection event be handled twice in dev builds.

## [0.1.6] - 2026-09-21

### Added

- **Custom actions**: create your own capsule actions (name + prompt, up to 10). They sit alongside the built-ins in the same reorderable list, and each one has a 试跑 panel that sends your sample text through the default model so you can check the prompt before using it.
- **Prompt 设置 page**: edit the instructions behind 翻译 / 解释 / 总结. What the editor shows is exactly what gets sent; the selected text follows as content. Edited actions are marked, and the default can be restored.
- **Capsule action count**: choose how many actions the capsule shows at once (2–8, default 4). The rest fold into a ˅ menu instead of squeezing the bar.
- **Update checks**: a new GitHub release is checked once a day and on demand from 设置 › 关于, with a menu-bar toast when one is found. The app never updates itself — 下载 opens the release page in your browser. Checks only read public release info and send no local data.
- **Esc closes the capsule** while it is visible.
- **Delete confirmations** for model services and custom actions, so an API key or a written prompt cannot disappear with one mis-click.

### Changed

- **Settings pages restructured**: 划词 is now three cards — 胶囊 (action count) / 动作 / 提取信息 — because 打开链接 / 写邮件 / 复制号码 / 复制验证码 only appear when the selection contains a URL, e-mail, phone number or code, so their relative order is meaningless. The custom-action try-run moved into a modal, which frees most of the row height.
- **All settings copy rewritten** to say what the page edits and how, in one product register instead of feature introductions; each page now states honestly whether a change reaches the capsule live or needs 保存更改.
- **Delete buttons unified** across model services, custom actions, search engines and disabled apps: one borderless icon button that turns red on hover.
- **保存更改 pinned to the bottom of the window** on every page, so long lists don't end at the bottom edge.
- **Pinning is now your preference**: a new result no longer re-pins the panel, so Esc and clicking away close it once you un-pin. Pinned or still-generating panels ignore the close.
- **Capsule and result panel surface**: dropped the frosted-glass material for a solid card with a hairline border and a CSS shadow; result panels can split into separate cards.
- **试跑 input**: the sample text is now something you paste in, replacing a fixed example sentence that the model sometimes answered as if it were a translation request.

### Fixed

- **Buttons that silently did nothing**: `window.alert` / `confirm` are no-ops in the embedded web view, so validation reminders never appeared and custom actions could not be deleted at all. Reminders now go through the global toast, confirmations through a modal.
- **Icon and label misaligned** inside buttons such as 删除.

## [0.1.5] - 2026-09-18

### Added

- **Three one-step recognition shortcuts**: 识图翻译 / 识图解释 / 识图总结 — press the shortcut, select a screen region, and the recognized text is automatically translated (via your default translate service), explained, or summarized in the result panel. Each has a customizable global shortcut (default ⌥T / ⌥E / ⌥D) with reset-to-default in the settings page.
- **All recognition actions in the tray menu**: 识图取字 / 识图翻译 / 识图解释 / 识图总结 now appear in the right-click tray menu (grouped, each showing its current shortcut), so every shortcut-triggerable action is also reachable by mouse.

### Changed

- **Fixed Chinese text recognition**: recognized Chinese text came out garbled or empty. Recognition now uses an accurate level with automatic language detection, which also handles mixed-language content better. Supersedes the Fast-level switch from 0.1.3.
- **Toast width adapts to content**: short messages hug the text instead of filling a fixed-width slot; long messages cap at a maximum width, wrap to two lines, then truncate.
- **Smoother toast show/hide animation**: replaced the per-frame native shadow (the jank source) with a CSS-drawn shadow and an ease-out curve.
- **Recognition features renamed for clarity**: 文本识别 → 识图取字, and the new one-step actions follow the same 识图X naming across the tray menu, settings, and result panel.
- **识图翻译 follows your translate settings**: the one-step shortcut and tray item use the configured default translate service (Baidu / DeepL / AI) instead of always using AI.
- **Extract panel polish**: row actions (打开 / 邮件 / 复制) appear on hover as an overlay instead of occupying a permanent column; each group shows an item count; rows are tighter; URLs show the domain emphasized with the path dimmed, and long links are collapsed to head + tail (hover shows the full address).
- **Source expand toggle moved**: the recognized-text expand/collapse chevron now sits on the divider below the source area instead of floating over the text, so every line uses the full width.
- **Shortcuts settings rows match the other pages** in spacing and hairline dividers.

### Fixed

- Toast appearing at inconsistent positions across runs.
- Toast glass material showing a frosted band around the card, or lagging one size behind after the width changed.
- Text selected together with surrounding page content (e.g. a Google result line "https://obsidian.md · 翻译此页") produced a broken URL that opened a blank page; page text glued onto the domain is now trimmed off.
- URLs with less common domains (such as `.sh` / `.md`) were not recognized at all; URL detection is now pattern-based (scheme + host) instead of a fixed domain-suffix list.

## [0.1.4] - 2026-09-17

### Added

- **Appearance setting**: the appearance page now offers a Light / Dark / Follow-system theme switch. Applies instantly to every surface — main window, selection capsule, result panel, pinned images, and toasts — on both the CSS variable layer and the native window theme (NSAppearance), so glass materials stay in sync. Follow-system keeps the previous behavior untouched.
- **Editable OCR source text**: the recognized text in the result panel is now editable (plain-text only). OCR mistakes can be corrected in place before running follow-up actions like translate, explain, or search — a one-character fix instead of a re-screenshot. Caret position survives re-renders; new recognitions reset the content.
- **Two-mode source area in the result panel**: before any action runs, the source text fills the panel (scrollable) so large captures are readable without a wall of blank space; running an action smoothly collapses it to a 3-line fold (expandable up to 220px, height follows content) and hands the space to the result. Mode switches, expand, and collapse are all animated via CSS `max-height`/`flex` transitions (respects reduced-motion).
- **Delete custom search engines**: custom engines in the search engine list now show a delete button on hover. The six built-in engines are system defaults — they can be disabled and reordered but not deleted. Deleting the default engine falls the default to the next enabled one; deleting the last enabled engine is blocked.
- **Pinned-image polish**: the hover toolbar (recognize / copy / close) now uses a frosted-glass background (semi-transparent + backdrop blur) instead of an opaque patch; pinned images get a hairline border so light screenshots stay visible on light wallpapers.
- **Cursor-anchored zoom for pinned images**: scrolling now zooms around the point under the cursor (the anchored spot stays put) instead of growing from the top-left corner; zoom sensitivity is continuous and gentler — trackpad micro-scrolls no longer overshoot.

### Changed

- **Text recognition results are pinned by default**: the OCR result panel no longer vanishes on a stray click while you read the source, pin the image, or run actions — consistent with selection-result panels. Closing it (✕) still unpins for the next session.
- **Typography consistency**: 11px Chinese labels (extract groups, mini buttons) raised to 12px to avoid blurry rendering on 1x displays; footer action buttons slightly taller (24px → 26px) for a more forgiving click target.

### Fixed

- Expanding the OCR source in a small window pushed the footer action row and result area out of the panel — the expanded height was a hard 220px that couldn't flex; it now yields to the window and scrolls internally.
- The source area was not scrollable while collapsed; long source text can now be scrolled in the 3-line fold.
- Pin-image from the result panel silently did nothing: the screenshot was consumed together with the OCR pending result before the pin command could take ownership. Image ownership now lives in its own store and survives panel consumption.
- The source expand/collapse toggle disappeared after one expand-collapse round trip: overflow was measured against the container height mid-transition; it is now measured against the fold height constant.
- Wheel-zoomed pinned images drifting on screen: position is now compensated per zoom anchor and clamped to the monitor.

## [0.1.3] - 2026-09-16

### Added

- **Footer layout for the result window**: the action row is now a footer pinned to the window bottom edge — stable with or without results, during streaming, and while resizing. The secondary menu (service/engine chips) is part of the footer: expanding it grows the window downward by exactly the menu height and collapsing shrinks it back, while the footer and content never move.
- **Window dragging from anywhere**: press and hold any blank area of the panel to drag it — works on the very first press, with no prior click needed to focus. Position and size are persisted on release, so the panel reopens where you left it.
- **Two-phase text recognition**: the result panel pops up immediately after region selection, showing the captured screenshot preview with a "recognizing" placeholder; recognized text fills in automatically when done. Perceived wait drops from the whole pipeline to just the capture.
- **Live Liquid Glass toggle**: theme settings now offer a single on/off switch (on by default); toggling mounts/unmounts the glass material at runtime with no restart. The tint picker was removed.

### Changed

- **Window size is user-owned**: width and height only change by dragging, clamped to 320–560 × 200–800; content never resizes the window. The one exception: expanding the secondary menu grows the window downward by the menu height, collapsing back on close.
- **Secondary menu interaction rules**: clicking a menu item keeps the menu open and moves the selected highlight to it (no longer stuck on the default service); the chevron is the only open/close toggle; clicking any primary action button collapses an expanded menu; new results reset both menu and selection.
- **Faster OCR**: recognition level switched from Accurate to Fast — several times quicker on screenshots with no noticeable quality difference.

### Fixed

- A family of result-panel layout desync bugs: the action row jumping when the secondary menu opened or closed, leftover empty space after collapsing, and the footer floating mid-window. Stale frozen heights now self-clear via resize confirmation, a timeout fallback, and result resets.
- Secondary menu invisible in fresh OCR results before running any action.
- First drag gesture on the result window swallowed by app activation; focus is now applied on plain clicks instead of presses.
- Deprecation warning from an `objc2 msg_send!` call (missing commas between selector arguments); the build is now warning-free.

## [0.1.2] - 2026-09-14

### Added

- **Global shortcut for text recognition (OCR)**: customizable global hotkey to start screen text recognition anytime; the tray menu shows the current shortcut, the settings page offers key recording, and changes take effect immediately.
- **Global toast notifications**: recognition failures and other errors now show in a lightweight bubble window that follows the cursor and auto-dismisses after 4 seconds — visible even in menu-bar-only mode with the main window hidden.
- **Summarize & Search actions in the OCR panel**: summarize the recognized text with AI, or search it with the default search engine. Translate and Search support secondary menus (service/engine selection) that expand right below the action row.
- **Dedicated result window for selection actions**: AI results (translate/explain/summarize) and extracted info now open in a standalone window below the capsule — pinned by default, freely draggable, immune to stray clicks. The window position and size are remembered across closes and app restarts ("pin it where you like it").
- **Keyboard support in the result window**: click the panel to focus, then `Esc`/`⌘W` closes, `⌘P` toggles pin (Bob-style).
- **User-resizable result window**: drag the bottom edge (height only) or the bottom-right corner (width + height limit, 320–560 × 200–800). Size is persisted with the position; short results still auto-shrink within your limits.

### Changed

- **Refined visual theme for all popovers** ("Queyu" design language): capsule, result panel, OCR panel, and toast share a clean white (dark: deep violet-tinted) surface, 12px corner radius, layered native window shadow, and an indigo brand accent.
- **OCR panel redesigned**:
  - Panel height adapts to content — no more large empty areas.
  - Action buttons are pinned to the bottom while results scroll independently in the middle.
  - Streaming output sticks to the bottom by default; scrolling up pauses auto-follow and shows a "jump to bottom" button — reading at your own pace.
  - The expand/collapse toggle for recognized text only appears when the text exceeds 3 lines.
- **More compact selection capsule**: tighter button height/spacing, 12px labels, hairline separators between action groups, smooth hover transitions.
- **Reworked settings navigation** to match the product flow: 划词 → 快捷键 → 模型服务 → 翻译 → 搜索引擎 → 禁用应用 → 权限 → 关于.
- **Smoother streaming**: chunk updates are batched (~60ms) for silky long-text rendering; repeated queries within 5 minutes return instantly from cache.
- Result panel typography opened up (13px/1.85, looser paragraphs & lists); "thinking" placeholder now breathes; completion flashes a green dot; original text styled in quote blue.
- **Result panel width now follows the capsule width** — no abrupt width jump when opening results.

### Fixed

- OCR result panel not appearing on consecutive recognitions when content size was unchanged.
- App crash on recognition failure (macOS UI API called from a background thread).
- Verbose error toasts on recognition failure; now shows concise reasons such as "未识别到文字" (no text recognized).
- Spurious blockquote styling in translation results caused by model-emitted markdown `>` markers (prompt constraint + parsing fallback).
- Search action in the OCR context now searches the recognized text instead of the previous selection.
- `pnpm tauri dev` failing to start due to an invalid esbuild build-script approval placeholder.
- Main window showing a stale hardcoded version; it now reads the real app version at runtime.
- CI universal build missing the `ocr_helper` extra binary (now lipo-ed before bundling).
