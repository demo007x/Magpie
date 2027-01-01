//! 划词捕获（docs/03-模块设计-划词捕获.md）：
//! 平台后端（macOS: CGEventTap+AX；Windows M2: UIA）→ 高层事件 → 本模块过滤与转发。
//! 全程不读写剪贴板；捕获失败静默。

pub enum CaptureEvent {
    Selection {
        text: String,
        x: f64,
        y: f64,
        app: String,
        /// 运行中应用的 bundle identifier（如 com.apple.Safari）；解析失败为空
        bid: String,
        pid: i32,
        /// 手势完成（松手）瞬间按住的修饰键位掩码（settings::MOD_* 组合）。
        /// 平台层只负责如实上报，是否弹出由 worker 读配置比对——判定集中在一处，
        /// 检测线程无需持有 AppHandle 或读配置。
        held_modifiers: u8,
    },
    PlainClick {
        x: f64,
        y: f64,
    },
    /// 拖动浮动条中：光标全局坐标
    DragMove {
        x: f64,
        y: f64,
    },
    DragEnd,
    /// 全局鼠标移动（悬浮胶囊可见时节流转发）：供前端合成 hover——
    /// 非 key 窗口收不到 mouseMoved，WebKit 只给活动页面渲染 :hover
    HoverMove {
        x: f64,
        y: f64,
    },
    /// 全局按下 Esc（回调侧已过滤为仅 Esc 按下，且浮动条/面板可能并未显示）
    Escape,
}

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "macos")]
pub use macos::start;
#[cfg(target_os = "macos")]
use macos::{
    ax_service_probe as platform_ax_service_probe,
    capture_available as platform_capture_available,
    front_source_pid as platform_front_source_pid,
    is_accessibility_granted,
    listen_event_access as platform_listen_event_access,
    open_accessibility_settings as open_platform_settings,
    prompt_accessibility as prompt_platform_accessibility,
    request_listen_access as platform_request_listen_access,
    request_screen_capture_access as platform_request_screen_capture_access,
    screen_capture_access as platform_screen_capture_access,
};

// Windows 后端：WH_MOUSE_LL 低级钩子 + UI Automation 选区查询（docs/03 §A.7）
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::start;
#[cfg(target_os = "windows")]
use windows::{
    ax_service_probe as platform_ax_service_probe,
    capture_available as platform_capture_available,
    front_source_pid as platform_front_source_pid,
    is_accessibility_granted,
    listen_event_access as platform_listen_event_access,
    open_accessibility_settings as open_platform_settings,
    prompt_accessibility as prompt_platform_accessibility,
    screen_capture_access as platform_screen_capture_access,
};

// 其余平台占位（Linux 等，无划词能力）
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod other;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub use other::start;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
use other::{
    ax_service_probe as platform_ax_service_probe,
    capture_available as platform_capture_available,
    front_source_pid as platform_front_source_pid,
    is_accessibility_granted,
    listen_event_access as platform_listen_event_access,
    open_accessibility_settings as open_platform_settings,
    prompt_accessibility as prompt_platform_accessibility,
    screen_capture_access as platform_screen_capture_access,
};

use serde::Serialize;
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Receiver;
use tauri::{AppHandle, Emitter};

use crate::{floating, settings};

/// 捕获静音开关：截图取词等系统交互期间置位，鼠标事件不入队、不触发划词判定
static CAPTURE_MUTED: AtomicBool = AtomicBool::new(false);

pub fn set_capture_muted(muted: bool) {
    CAPTURE_MUTED.store(muted, Ordering::Relaxed);
}

pub fn capture_muted() -> bool {
    CAPTURE_MUTED.load(Ordering::Relaxed)
}

/// RAII 守卫：创建即静音，Drop 时自动解除（任何退出路径都不会漏）
pub struct CaptureMuteGuard;

impl CaptureMuteGuard {
    pub fn new() -> Self {
        set_capture_muted(true);
        Self
    }
}

impl Default for CaptureMuteGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for CaptureMuteGuard {
    fn drop(&mut self) {
        set_capture_muted(false);
    }
}

// 划词弹出门控已统一收敛到 spawn_worker：平台层随 Selection 上报「松手瞬间
// 按住哪些修饰键」的位掩码，worker 读配置比对，判定只在一处。旧的挂起槽
// （PendingPop / park / pop / deadline）随 issue #14 的路径②一并删除——
// 只保留「按住辅助键 + 拖选、松开鼠标弹」这一条触发方式。

/// 捕获链路调试日志：stderr 仅 debug 构建；文件（magpie.log，与 settings 同
/// 目录）全构建落盘——release 用户的「复制日志」按钮依赖它
pub(crate) fn debug_log(msg: impl std::fmt::Display) {
    if cfg!(debug_assertions) {
        eprintln!("[magpie:capture] {msg}");
    }
    crate::user_log(&format!("[capture] {msg}"));
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStatus {
    pub granted: bool,
    /// AX 服务实测可用（TCC 信任 ≠ AX 放行，缓存异常时割裂）
    pub ax_service_ok: bool,
    /// 输入监控权限（缺失时事件 tap 收不到其他应用的事件，浮动条不弹）
    pub listen_event_access: bool,
    /// 屏幕录制权限（OCR 截图取词需要）
    pub screen_capture_access: bool,
    /// 划词捕获在本平台是否真实可用：前端据此显隐「划词/黑名单」导航
    ///（无能力的菜单不显示，winVmac Windows 适配约定）
    pub capture_available: bool,
    pub platform: String,
}

#[tauri::command]
pub fn capture_status(app: AppHandle) -> CaptureStatus {
    let granted = is_accessibility_granted();
    let status = CaptureStatus {
        granted,
        ax_service_ok: platform_ax_service_probe(),
        listen_event_access: platform_listen_event_access(),
        screen_capture_access: platform_screen_capture_access(),
        capture_available: platform_capture_available(),
        platform: std::env::consts::OS.to_string(),
    };
    let _ = app.emit("capture://permission", json!({ "granted": granted }));
    status
}

/// 发起输入监控授权请求（macOS）：系统自动注册当前二进制进「输入监控」列表；
/// 未通过时代开设置面板。非 macOS 恒 true（无该权限开关）
#[tauri::command]
pub fn request_listen_access() -> bool {
    #[cfg(target_os = "macos")]
    return platform_request_listen_access();
    #[cfg(not(target_os = "macos"))]
    return true;
}

/// 发起屏幕录制授权请求（macOS）：系统弹窗授权。非 macOS 恒 true
#[tauri::command]
pub fn request_screen_capture_access() -> bool {
    #[cfg(target_os = "macos")]
    return platform_request_screen_capture_access();
    #[cfg(not(target_os = "macos"))]
    return true;
}

#[tauri::command]
pub fn open_accessibility_settings() {
    open_platform_settings();
}

/// 让应用自己发起授权请求：系统自动把当前运行的二进制注册进辅助功能列表，
/// 返回当前是否已授权（未授权时系统已代为打开设置面板）
#[tauri::command]
pub fn prompt_accessibility() -> bool {
    prompt_platform_accessibility()
}

/// 当前前台应用的进程号（读不到为 0）。供划词之外的入口在「刚开始、还没建
/// 自己的窗口」时记下来源：识图框选用它在存笔记/建卡时反查页面链接，与划词
/// 事件自带的 pid 走同一条链路。必须在自家窗口抢到前台之前调用
pub fn front_source_pid() -> i32 {
    platform_front_source_pid()
}

/// 过滤 + 转发（docs/03 §3.4，顺序即优先级）：
/// 1. 自身进程 2. 应用黑名单 3.（重复抑制在平台后端做）
pub fn spawn_worker(app: AppHandle, rx: Receiver<CaptureEvent>) {
    std::thread::spawn(move || {
        let my_pid = std::process::id() as i32;
        while let Ok(ev) = rx.recv() {
            // 一次读快照供本轮判定：总开关与辅助键门控共用同一份配置，
            // 避免两次读取之间配置被改动导致判定不一致。
            let s = settings::current(&app);
            // 划词功能总开关：托盘菜单关闭后，所有选区事件直接丢弃
            if !s.capture_enabled {
                continue;
            }
            match ev {
                CaptureEvent::Selection { text, x, y, app: app_path, bid, pid, held_modifiers } => {
                    if pid == my_pid {
                        debug_log("selection 跳过：自身进程");
                        continue;
                    }
                    // 无效选区：双击空白等场景取不到内容，不弹胶囊
                    if text.trim().is_empty() {
                        debug_log("selection 跳过：空选区");
                        continue;
                    }
                    if settings::is_blacklisted(&app, &app_path, Some(&bid)) {
                        debug_log(format!(
                            "selection 跳过：黑名单命中 app={app_path} bid={bid}"
                        ));
                        continue;
                    }

                    // 划词弹出门控（issue #14 定案）：启用辅助键后只保留
                    // 「按住配置键 + 拖选、松开鼠标弹」一条路径。平台层如实上报
                    // 松手瞬间按住的修饰键位掩码，worker 在此读配置比对——
                    // 没按住就直接丢弃，不再挂起等待补按（路径②已删除）。
                    if s.capture_assist_enabled {
                        let want = settings::assist_key_mask(&s.capture_assist_key);
                        if held_modifiers & want == 0 {
                            debug_log(format!(
                                "selection 跳过：未按住辅助键 held={held_modifiers:#b} want={want:#b} app={app_path:?}"
                            ));
                            continue;
                        }
                    }

                    // 正常通过不发日志：取词侧（forward_selection）已打完整信息，
                    // 这里再打一遍即每次划词双份刷屏
                    let _ = app.emit(
                        "selection://captured",
                        // pid 供智能提取/日历路径反查来源页面 URL（AXFocusedApplication
                        // 在点击瞬间不稳定，按 pid 直连可靠，见 pageurl.rs）
                        json!({ "text": text, "x": x, "y": y, "app": app_path, "pid": pid }),
                    );
                    // 新选区：未钉住的 OCR 独立窗口随收起（钉住则保留）
                    floating::dismiss_ocr_if_unpinned(&app);
                }
                CaptureEvent::PlainClick { x, y } => {
                    // 点击浮动条/识别面板/截图遮罩本身：不 dismiss（避免点面板
                    // 反而被隐藏）。遮罩上的取消由遮罩页自己判定（点选区外发
                    // cancel 命令）——Windows 拖选被自身闸门拒绝后兜底的
                    // PlainClick 落点必在遮罩上，不抑制会把会话胶囊误杀
                    let in_ocr = floating::ocr_rect_contains(&app, x, y, 8.0);
                    if floating::rect_contains(&app, x, y, 4.0)
                        || in_ocr
                        || crate::shelf::shelf_rect_contains(&app, x, y, 8.0)
                        || floating::snip::mask_rect_contains(&app, x, y, 4.0)
                    {
                        continue;
                    }
                    if floating::is_visible(&app) {
                        let _ = app.emit("selection://dismiss", json!({}));
                    }
                    // 未钉住的 OCR 窗口随普通单击收起（钉住则保留）
                    floating::dismiss_ocr_if_unpinned(&app);
                }
                CaptureEvent::DragMove { x, y } => floating::apply_drag(&app, x, y),
                CaptureEvent::HoverMove { x, y } => floating::route_hover(&app, x, y),
                CaptureEvent::DragEnd => floating::end_drag(&app),
                CaptureEvent::Escape => {
                    // Esc 收起与点击空白走同一个事件：钉住/流式中的「忽略」判定
                    // 全部留在前端 dismiss 守卫里（单一事实来源），此处只管
                    // 「有没有东西可收」——两者都不可见时不发无谓的事件
                    if floating::is_visible(&app) || floating::ocr_visible(&app) {
                        let _ = app.emit("selection://dismiss", json!({}));
                    }
                }
            }
        }
    });
}
