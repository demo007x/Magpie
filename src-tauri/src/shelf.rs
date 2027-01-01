//! 内容暂存架（shelf）：划词内容随手放进一个常驻的中转面板，攒成一批再整批处理或送出。
//!
//! 定位是「屏幕文字的中转站」——内容落盘保存在本机（`shelf.json`，与 settings.json
//! 同目录，不上传），跨重启保留；容量默认 30 条（设置页可调，5–200）+ 超出移除最早，
//! 保证它不会退化成第二个收藏箱（不自建下游）。关闭总开关只隐藏架窗，内容与文件都
//! 保留（重新打开还在）。
//!
//! 窗口：预建常驻隐藏的 `shelf` 窗口（tauri.conf.json `create: false`，setup 里
//! 统一 build），复用 floating.html 前端，由 `ShelfView.tsx` 按 label 分流渲染。
//! 显示走 `floating::show_without_activation`（macOS 不抢焦点 + Windows 显示后
//! 显式置顶），尺寸由前端测量内容后经 `shelf_set_size` 同步。
//!
//! 键盘：架窗需要键盘（Esc / ⌫ / ⌘A / ⌘C），因此**不**加入 main.rs 里「Windows
//! 常驻窗统一设为不可聚焦」的循环——策略是「入架不激活、用户主动点击后才接管」。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewWindow};

use crate::floating::{self, WindowPos};

/// 窗口 label（与 tauri.conf.json / main.rs 的窗口循环三处同步）
const LABEL: &str = "shelf";

/// 容量默认值（设置页可改）：文字是拿来中转的，不是拿来堆的
pub const DEFAULT_CAPACITY: usize = 30;
/// 容量下限 / 上限：设置页与运行时同一套钳制（settings.shelf_capacity 可能被
/// 手改配置文件写坏，读取处一律 clamp，不信任存储值）
pub const MIN_CAPACITY: usize = 5;
pub const MAX_CAPACITY: usize = 200;
/// 单条文本上限（Unicode 标量数）：超出截断并打标记
pub const MAX_TEXT_CHARS: usize = 2000;

/// 架窗宽度（逻辑 px）：用户拖左缘调宽（右缘固定，架窗默认贴右缘停靠），记忆落盘。
/// 下限 400 是可读性底线——320 时条目两行截断只显示二十来个字、来源行频繁截断、
/// 六个动作按钮刚好卡满一行，再窄只会更糟。高度仍由内容测量回填，两者来源不同、互不干扰
pub const DEFAULT_WIDTH: f64 = 400.0;
pub const MIN_WIDTH: f64 = 400.0;
pub const MAX_WIDTH: f64 = 560.0;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfItem {
    pub id: u64,
    pub text: String,
    /// 文本超过 MAX_TEXT_CHARS 被截断
    pub truncated: bool,
    /// 来源应用（进程路径或应用名，前端取末段展示）
    pub source_app: String,
    /// 来源页面链接（仅网页场景有，其余为空串）
    pub source_url: String,
    /// 加入时间（Unix 毫秒，前端格式化）
    pub created_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfAddResult {
    /// 新条目 id（重复入架时为已存在那条的 id）
    pub id: u64,
    pub count: usize,
    /// 架中已有同文，未新增
    pub duplicate: bool,
    /// 满架，最早的一条被移除
    pub dropped: bool,
}

static SEQ: AtomicU64 = AtomicU64::new(1);
static ITEMS: Mutex<Vec<ShelfItem>> = Mutex::new(Vec::new());
static COLLAPSED: Mutex<bool> = Mutex::new(false);
/// 最近一次落位（逻辑坐标，左上角）：首次显示后不再自动摆位
static LAST_POS: Mutex<Option<(f64, f64)>> = Mutex::new(None);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 统一加锁入口：锁中毒（panic 持锁）时取回内部值继续用——架子是纯内存中转，
/// 宁可继续工作也不要让一条脏数据把整个功能带走
fn with_items<T>(f: impl FnOnce(&mut Vec<ShelfItem>) -> T) -> T {
    let mut guard = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

fn item_count() -> usize {
    with_items(|v| v.len())
}

fn emit_changed(app: &AppHandle) {
    let _ = app.emit("shelf://changed", json!({ "count": item_count() }));
    // 常驻窗口的 listen 注册时序不稳（toast 已实证：改用 eval 直调 `window.__toastShow`
    // 而非事件系统）——对架窗再直调一次刷新，保证隐藏 / 后台状态下也能同步。
    // 前端未注册时 `&&` 短路，窗口未加载完也无害
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.eval("window.__shelfReload && window.__shelfReload()");
    }
}

/// 功能开关：唯一真相是「划词」页动作卡里的「暂存」动作开关（settings.actions.shelf）——
/// 暂存架页不再有第二个总开关（两个开关管同一件事必然打架）
fn enabled(app: &AppHandle) -> bool {
    crate::settings::current(app).actions.shelf
}

/// 当前容量（条）：读设置并钳制——配置文件可能被手改坏，不信任存储值
fn capacity(app: &AppHandle) -> usize {
    crate::settings::current(app)
        .shelf_capacity
        .clamp(MIN_CAPACITY, MAX_CAPACITY)
}

/// 容量变化后立即裁剪（保存设置时由 settings 调用）：FIFO 移除最早的，落盘并广播。
/// 不做的话要等下一次入架才生效，用户会看到「设了 10 条却还剩 30 条」
pub fn apply_capacity(app: &AppHandle) {
    let cap = capacity(app);
    let trimmed = with_items(|v| {
        if v.len() <= cap {
            return false;
        }
        let excess = v.len() - cap;
        v.drain(..excess);
        true
    });
    if trimmed {
        crate::user_log(&format!("[shelf] 容量调整为 {cap} 条，已按 FIFO 移除最早的条目"));
        persist(app);
        emit_changed(app);
    }
}

/// 用户拖拽调宽架窗（拖拽结束调用）：钳制后持久化，并广播设置变化——
/// 宽度是用户偏好（有人喜欢窄、有人喜欢宽），不写死；下限见 MIN_WIDTH
#[tauri::command]
pub fn shelf_set_width(app: AppHandle, width: f64) {
    let w = width.clamp(MIN_WIDTH, MAX_WIDTH);
    crate::settings::patch(&app, |st| st.shelf_width = w);
    let _ = app.emit("settings://changed", ());
}

/// 关闭「暂存」动作后的收尾：只隐藏架窗，内容与落盘文件都保留——重新打开时内容还在
/// （保存设置时由 settings 调用）
pub fn disable_shelf(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.hide();
    }
}

fn remember_pos(x: f64, y: f64) {
    *LAST_POS.lock().unwrap_or_else(|e| e.into_inner()) = Some((x, y));
}

// ---------------------------------------------------------------- 落盘

/// 落盘文件：与 settings.json 同目录（应用配置目录），不上传
fn store_path(app: &AppHandle) -> Option<PathBuf> {
    let settings = app.try_state::<crate::settings::SettingsPath>()?.0.clone();
    settings.parent().map(|dir| dir.join("shelf.json"))
}

/// 上一次写盘是否成功（供前端提示「内容未能保存到磁盘」）
static PERSIST_OK: AtomicBool = AtomicBool::new(true);

/// 架内变化后写盘。失败不打断入架——内存态仍是真相，下一次变化会再试一次；
/// 失败状态经 `shelf_store_ok` 暴露给前端，用户能看到「重启后可能丢失」，
/// 而不是以为已经存好了。
///
/// 原子替换：先写临时文件再 rename。直接覆盖写遇到断电 / 崩溃会留下半截文件，
/// 下次启动解析失败等于整批丢失。
fn persist(app: &AppHandle) {
    let Some(path) = store_path(app) else {
        PERSIST_OK.store(false, Ordering::Relaxed);
        return;
    };
    let items = with_items(|v| v.clone());
    let Ok(json) = serde_json::to_string_pretty(&items) else {
        PERSIST_OK.store(false, Ordering::Relaxed);
        return;
    };
    let tmp = path.with_extension("json.tmp");
    let ok = std::fs::write(&tmp, &json)
        .and_then(|()| std::fs::rename(&tmp, &path))
        .is_ok();
    if !ok {
        let _ = std::fs::remove_file(&tmp);
    }
    PERSIST_OK.store(ok, Ordering::Relaxed);
}

/// 上一次写盘是否成功（前端内容页据此提示「内容未能保存到磁盘」）
#[tauri::command]
pub fn shelf_store_ok() -> bool {
    PERSIST_OK.load(Ordering::Relaxed)
}

/// 启动时从磁盘载入（setup 里 settings::init 之后调用）。文件不存在 / 解析失败 =
/// 空架起步，不报错——落盘是「防意外丢失」，不是必须成功的依赖
pub fn init(app: &AppHandle) {
    let Some(path) = store_path(app) else { return };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return;
    };
    let mut items = match serde_json::from_str::<Vec<ShelfItem>>(&text) {
        Ok(items) => items,
        Err(e) => {
            // 解析失败：保留现场（改名备份）而不是静默丢弃——可能是手改坏或写入被打断，
            // 备份文件留给用户自行取回，应用从空架起步
            let bad = path.with_extension("json.bad");
            let _ = std::fs::rename(&path, &bad);
            crate::user_log(&format!(
                "[shelf] shelf.json 解析失败（{e}），已备份为 shelf.json.bad，空架起步"
            ));
            return;
        }
    };
    // 容量兜底：文件被手改过、或容量被调小后条数超限，按最早的裁掉
    let cap = capacity(app);
    if items.len() > cap {
        let excess = items.len() - cap;
        items.drain(..excess);
    }
    // id 续接：运行期新条目从最大 id 之后编号，避免与已载入的撞号
    let max = items.iter().map(|i| i.id).max().unwrap_or(0);
    SEQ.store(max + 1, Ordering::Relaxed);
    with_items(|v| *v = items);
}

// ---------------------------------------------------------------- 条目

fn shelf_add_inner(
    app: &AppHandle,
    text: String,
    source_app: String,
    source_url: Option<String>,
) -> ShelfAddResult {
    // 总开关关闭：拒绝入架（前端此时也不显示「暂存」动作，此处是兜底闸）
    if !enabled(app) {
        return ShelfAddResult {
            id: 0,
            count: 0,
            duplicate: false,
            dropped: false,
        };
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return ShelfAddResult {
            id: 0,
            count: item_count(),
            duplicate: false,
            dropped: false,
        };
    }
    // 同文不重复入架：返回已存在那条的 id，前端据此高亮
    let existing = with_items(|v| v.iter().find(|i| i.text == trimmed).map(|i| i.id));
    if let Some(id) = existing {
        return ShelfAddResult {
            id,
            count: item_count(),
            duplicate: true,
            dropped: false,
        };
    }

    let truncated = trimmed.chars().count() > MAX_TEXT_CHARS;
    let text = if truncated {
        trimmed.chars().take(MAX_TEXT_CHARS).collect::<String>()
    } else {
        trimmed.to_string()
    };
    let id = SEQ.fetch_add(1, Ordering::Relaxed);
    let cap = capacity(app);
    let dropped = with_items(|v| {
        let mut dropped = false;
        // FIFO：满架（或容量被调小后仍超限）时移除最早的，直到腾出位置
        while v.len() >= cap {
            v.remove(0);
            dropped = true;
        }
        v.push(ShelfItem {
            id,
            text,
            truncated,
            source_app,
            source_url: source_url.unwrap_or_default(),
            created_at: now_ms(),
        });
        dropped
    });
    persist(app);
    emit_changed(app);
    ShelfAddResult {
        id,
        count: item_count(),
        duplicate: false,
        dropped,
    }
}

/// 入架：同文去重、超长截断、满架丢弃最早。
#[tauri::command]
pub fn shelf_add(
    app: AppHandle,
    text: String,
    source_app: String,
    source_url: Option<String>,
) -> ShelfAddResult {
    let r = shelf_add_inner(&app, text, source_app, source_url);
    // 入架结果落用户日志：架窗计数与实际不一致时（如隐藏期间事件被节流），
    // 这行能直接区分「没入架」与「入架了但没刷新」
    crate::user_log(&format!(
        "[shelf] add → id={} count={} duplicate={} dropped={} enabled={}",
        r.id,
        r.count,
        r.duplicate,
        r.dropped,
        enabled(&app)
    ));
    r
}

#[tauri::command]
pub fn shelf_list() -> Vec<ShelfItem> {
    with_items(|v| v.clone())
}

#[tauri::command]
pub fn shelf_remove(app: AppHandle, id: u64) -> usize {
    with_items(|v| v.retain(|i| i.id != id));
    persist(&app);
    emit_changed(&app);
    item_count()
}

#[tauri::command]
pub fn shelf_clear(app: AppHandle) {
    with_items(|v| v.clear());
    persist(&app);
    emit_changed(&app);
}

/// 按给定 id 顺序重排；未列出的条目保持相对顺序追加在末尾
#[tauri::command]
pub fn shelf_reorder(app: AppHandle, ids: Vec<u64>) -> usize {
    with_items(|v| {
        let mut ordered: Vec<ShelfItem> = ids
            .iter()
            .filter_map(|id| v.iter().find(|i| i.id == *id).cloned())
            .collect();
        let rest: Vec<ShelfItem> = v.iter().filter(|i| !ids.contains(&i.id)).cloned().collect();
        ordered.extend(rest);
        *v = ordered;
    });
    persist(&app);
    emit_changed(&app);
    item_count()
}

// ---------------------------------------------------------------- 窗口

/// 首次显示：贴窗口当前所在显示器的右缘摆放；此后沿用用户拖动后的位置
fn place_if_first(win: &WebviewWindow) {
    if LAST_POS.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
        return;
    }
    let scale = win.scale_factor().unwrap_or(2.0);
    let (w, h) = win
        .outer_size()
        .map(|s| (s.width as f64 / scale, s.height as f64 / scale))
        .unwrap_or((336.0, 60.0));
    let (cx, cy) = win
        .outer_position()
        .ok()
        .map(|p| (p.x as f64 / scale + w / 2.0, p.y as f64 / scale + h / 2.0))
        .unwrap_or((0.0, 0.0));
    let (m_l, m_t, m_r, m_b) = floating::monitor_rect(win, cx, cy);
    let x = (m_r - w - 16.0).max(m_l);
    let y = (m_t + 96.0).min((m_b - h).max(m_t));
    let (x, y) = floating::snap_pos(win, x, y);
    let _ = win.set_position(LogicalPosition::new(x, y));
    remember_pos(x, y);
}

fn shelf_show_inner(app: &AppHandle) -> Result<(), String> {
    let Some(win) = app.get_webview_window(LABEL) else {
        return Err("shelf window missing".into());
    };
    // 总开关关闭：保持隐藏（快捷键与导流都走这里，兜底闸）
    if !enabled(app) {
        let _ = win.hide();
        return Ok(());
    }
    place_if_first(&win);
    let shown = floating::show_without_activation(&win);
    // 唤出即刷新：架窗隐藏期间 webview 可能被系统节流，架内变化事件未必被处理，
    // 显示时补发一次让前端重拉列表（否则「暂存了好几条、打开却是 0 条」）
    emit_changed(app);
    shown
}

#[tauri::command]
pub fn shelf_show(app: AppHandle) -> Result<(), String> {
    shelf_show_inner(&app)
}

#[tauri::command]
pub fn shelf_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.hide();
    }
}

#[tauri::command]
pub fn shelf_window_pos(window: WebviewWindow) -> Option<WindowPos> {
    if window.label() != LABEL {
        return None;
    }
    let scale = window.scale_factor().unwrap_or(2.0);
    window.outer_position().ok().map(|p| WindowPos {
        x: p.x as f64 / scale,
        y: p.y as f64 / scale,
    })
}

/// 拖动架窗：目标位置钳制在屏幕内后落位（与结果窗 / 钉图同一范式）
#[tauri::command]
pub fn move_shelf(window: WebviewWindow, x: f64, y: f64) {
    if window.label() != LABEL {
        return;
    }
    floating::clamp_move_window(&window, x, y);
    if let Ok(pos) = window.outer_position() {
        let scale = window.scale_factor().unwrap_or(2.0);
        remember_pos(pos.x as f64 / scale, pos.y as f64 / scale);
    }
}

/// 尺寸同步（前端测量内容后调用；窗口 = 卡片 + 四周 8px 出血）。
/// 折叠 / 展开切换宽度变化时锚定右缘——架窗贴屏幕右缘停靠，展开不向内推。
#[tauri::command]
pub fn shelf_set_size(
    window: WebviewWindow,
    width: f64,
    height: f64,
    anchor_left: Option<bool>,
) -> Result<(), String> {
    if window.label() != LABEL {
        return Ok(());
    }
    let scale = window.scale_factor().unwrap_or(2.0);
    // 尺寸吸附物理像素网格：半像素尺寸会触发整窗重采样发虚（同 pin.rs）
    let to_grid = |v: f64| (v * scale).round() / scale;
    let (w, h) = (to_grid(width.max(48.0)), to_grid(height.max(40.0)));
    let old = window
        .outer_size()
        .ok()
        .map(|s| (s.width as f64 / scale, s.height as f64 / scale));
    let pos = window
        .outer_position()
        .ok()
        .map(|p| (p.x as f64 / scale, p.y as f64 / scale));
    window
        .set_size(LogicalSize::new(w, h))
        .map_err(|e| e.to_string())?;
    if let (Some((old_w, _)), Some((px, py))) = (old, pos) {
        let (m_l, m_t, m_r, m_b) = floating::monitor_rect(&window, px + old_w / 2.0, py + 20.0);
        // 锚定边：默认右缘固定（拖左缘改宽，架窗贴右缘停靠）；anchor_left = true 时
        // 左缘固定（拖右缘改宽）。两侧都能拖——架窗可被拖到屏幕任意位置，
        // 只给一个方向会让"窗口移到了左边却只有右边缘能调"变得别扭
        let target_x = if anchor_left.unwrap_or(false) {
            px
        } else {
            px + old_w - w
        };
        let nx = target_x.clamp(m_l, (m_r - w).max(m_l));
        let ny = py.clamp(m_t, (m_b - h).max(m_t));
        let (nx, ny) = floating::snap_pos(&window, nx, ny);
        let _ = window.set_position(LogicalPosition::new(nx, ny));
        remember_pos(nx, ny);
    }
    Ok(())
}

#[tauri::command]
pub fn shelf_get_collapsed() -> bool {
    *COLLAPSED.lock().unwrap_or_else(|e| e.into_inner())
}

#[tauri::command]
pub fn shelf_set_collapsed(collapsed: bool) {
    *COLLAPSED.lock().unwrap_or_else(|e| e.into_inner()) = collapsed;
}

/// 点是否落在架窗矩形内（含 pad 边距）——抑制「点击暂存架本身」触发的划词收起
/// （与 ocr_rect_contains 同构）
pub fn shelf_rect_contains(app: &AppHandle, x: f64, y: f64, pad: f64) -> bool {
    app.get_webview_window(LABEL).map_or(false, |w| {
        if !w.is_visible().unwrap_or(false) {
            return false;
        }
        let scale = w.scale_factor().unwrap_or(2.0);
        let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) else {
            return false;
        };
        let (lx, ly) = (pos.x as f64 / scale, pos.y as f64 / scale);
        let (lw, lh) = (size.width as f64 / scale, size.height as f64 / scale);
        x >= lx - pad && x <= lx + lw + pad && y >= ly - pad && y <= ly + lh + pad
    })
}

/// 架窗当前矩形（逻辑坐标 x, y, w, h）；不可见时 None
pub fn visible_rect(app: &AppHandle) -> Option<(f64, f64, f64, f64)> {
    let w = app.get_webview_window(LABEL)?;
    if !w.is_visible().unwrap_or(false) {
        return None;
    }
    let scale = w.scale_factor().unwrap_or(2.0);
    let pos = w.outer_position().ok()?;
    let size = w.inner_size().ok()?;
    Some((
        pos.x as f64 / scale,
        pos.y as f64 / scale,
        size.width as f64 / scale,
        size.height as f64 / scale,
    ))
}

/// 结果窗避让暂存架：矩形相交时优先左移到架窗左缘之外，其次下移 / 上移；
/// 都放不下则保持原位（宁可重叠也不把结果窗推出屏外）。
/// m = 落位所在显示器的逻辑矩形 (left, top, right, bottom)
pub fn avoid_shelf(
    app: &AppHandle,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    m: (f64, f64, f64, f64),
) -> (f64, f64) {
    let Some((sx, sy, sw, sh)) = visible_rect(app) else {
        return (x, y);
    };
    let intersects = x < sx + sw && x + w > sx && y < sy + sh && y + h > sy;
    if !intersects {
        return (x, y);
    }
    let (m_l, m_t, m_r, m_b) = m;
    const GAP: f64 = 12.0;
    // 架窗贴右缘停靠：左移是第一优先
    let left = sx - w - GAP;
    if left >= m_l {
        return (left, y);
    }
    let cx = x.clamp(m_l, (m_r - w).max(m_l));
    let below = sy + sh + GAP;
    if below + h <= m_b {
        return (cx, below);
    }
    let above = sy - h - GAP;
    if above >= m_t {
        return (cx, above);
    }
    (x, y)
}

/// 快捷键触发：架窗已显示则隐藏，否则显示（条目保留——隐藏 ≠ 清空）
pub fn toggle_shelf_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            return;
        }
    }
    let _ = shelf_show_inner(app);
}

/// dev 布局验证：`MAGPIE_DEBUG_SHELF=1` 启动后塞入示例条目并显示架窗。
/// 与 `MAGPIE_DEBUG_FILE_OCR` 同一范式，release 构建无此分支。
#[cfg(debug_assertions)]
pub fn debug_seed(app: &AppHandle) {
    if std::env::var("MAGPIE_DEBUG_SHELF").as_deref() != Ok("1") {
        return;
    }
    let samples = [
        (
            "The magpie is one of the few animals that recognises itself in a mirror.",
            "/Applications/Google Chrome.app",
            Some("https://example.com/magpie"),
        ),
        (
            "喜鹊是少数能在镜子中认出自己的动物之一。",
            "/Applications/WeChat.app",
            None,
        ),
        (
            "Quarterly revenue grew 12% year over year, driven by subscription renewals and higher average selling price.",
            "/System/Applications/Preview.app",
            None,
        ),
    ];
    for (text, app_path, url) in samples {
        shelf_add_inner(
            app,
            text.to_string(),
            app_path.to_string(),
            url.map(|u| u.to_string()),
        );
    }
    let _ = shelf_show_inner(app);
}
