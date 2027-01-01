//! 设置：JSON 配置（默认 DeepSeek 预设），内存 Mutex 缓存。
//! 安全注记：API Key 明文本机存储（ADR-07），M2 迁移系统钥匙串。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    /// 请求形态："chat" = OpenAI Chat Completions（默认）；"responses" =
    /// OpenAI Responses API（input/instructions/reasoning.effort，类型化 SSE 事件）
    #[serde(default = "default_provider_form")]
    pub form: String,
    /// 思考模式：开启 = 注入厂商思考开关参数（更准更慢）；关闭 = 注入关闭参数
    /// （仅已知厂商，见 ai.rs::thinking_patch）；未知厂商不传任何参数（保持厂商默认）
    #[serde(default)]
    pub thinking: bool,
}

fn default_provider_form() -> String {
    "chat".into()
}

impl Default for Provider {
    fn default() -> Self {
        Self {
            id: "p1".into(),
            name: "DeepSeek".into(),
            base_url: "https://api.deepseek.com".into(),
            api_key: String::new(),
            model: "deepseek-chat".into(),
            form: default_provider_form(),
            thinking: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Actions {
    pub translate: bool,
    pub explain: bool,
    pub summarize: bool,
    pub copy: bool,
    pub search: bool,
    /// 胶囊动作：朗读选中的内容（需已下载音色包，未装时点击给下载指引）
    pub speak: bool,
    /// 上下文动作：选中文本为 URL 时「打开链接」
    pub link: bool,
    /// 上下文动作：选中文本为邮箱时「写邮件」
    pub email: bool,
    /// 上下文动作：选中文本含验证码时「复制验证码」
    pub code: bool,
    /// 上下文动作：选中文本含电话号码时「复制号码」
    pub tel: bool,
    /// 上下文动作：选中文本含日期时「加入日历」（NSDataDetector）
    pub date: bool,
    /// 上下文动作：选中文本含地点时「打开地图」（启发式）
    pub addr: bool,
    /// 上下文动作：整段选区就是一个本机路径时「打开位置」（仅 Windows，见 paths.rs）
    pub path: bool,
    /// 接入动作：已配置 vault 时「存入笔记」（Obsidian 文件直写）
    pub obsidian: bool,
    /// 接入动作：已连接 AnkiConnect（deck 非空）时「Anki」划词建卡
    pub anki: bool,
    /// 离线动作：词库可用（dict_status = ready）时「词典」就地取词——零网络、零 Key
    pub dict: bool,
    /// 胶囊动作：把选中的内容放进内容暂存架（内存中转，不落盘）
    pub shelf: bool,
}

impl Default for Actions {
    fn default() -> Self {
        Self {
            translate: true,
            explain: true,
            summarize: true,
            copy: true,
            search: true,
            speak: true,
            link: true,
            email: true,
            code: true,
            tel: true,
            date: true,
            addr: true,
            path: true,
            obsidian: true,
            anki: true,
            dict: true,
            shelf: true,
        }
    }
}

/// 搜索引擎（自定义引擎列表项）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchEngine {
    pub name: String,
    /// 链接模板，{q} 为选中文本
    pub url: String,
    pub enabled: bool,
}

impl Default for SearchEngine {
    fn default() -> Self {
        Self { name: String::new(), url: String::new(), enabled: true }
    }
}

fn engine(name: &str, url: &str) -> SearchEngine {
    SearchEngine { name: name.into(), url: url.into(), enabled: true }
}

fn default_engines() -> Vec<SearchEngine> {
    vec![
        engine("百度AI", "https://wenxin.baidu.com/search?word={q}"),
        engine("百度", "https://www.baidu.com/s?wd={q}"),
        engine("GoogleAI", "https://www.google.com/search?q={q}&udm=50"),
        engine("Google", "https://www.google.com/search?q={q}"),
        engine("必应", "https://www.bing.com/search?q={q}"),
        engine("GitHub", "https://github.com/search?q={q}"),
    ]
}

/// 单服务凭据：单密钥服务只用 key；签名式（appId+密钥）两者都用。
/// 空值不落盘（skip_serializing_if），未填写的字段不出现在 settings.json
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ServiceCredentials {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub app_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub key: String,
    /// 区域资源标识：微软/腾讯等按区域接入的厂商需要（全球/默认区可空）
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub region: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TranslateConfig {
    /// 启用的翻译服务（多选，浮动条「翻译」展开列表）：["ai", "baidu", "deepl"]
    pub enabled: Vec<String>,
    /// 默认服务（浮动条「翻译」单击直达）；alias 兼容旧配置的单选 service 字段
    #[serde(alias = "service")]
    pub default: String,
    /// 服务展示顺序（设置页行序与浮动条展开顺序）；缺省 id 按注册表顺序追加
    pub order: Vec<String>,
    /// 各服务凭据（key = 服务 id）。新增厂商只加 map 条目，不再加字段
    #[serde(default)]
    pub credentials: std::collections::BTreeMap<String, ServiceCredentials>,
    /// 旧版百度翻译凭据：仅作升级迁移的读取口，init 载入时搬进 credentials
    /// 后清空（skip 序列化 = 迁移完成后 settings.json 不再出现这些字段）
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub app_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub app_key: String,
    /// 旧版 DeepL Authentication Key：同上，迁移后恒为空
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub deepl_key: String,
}

impl Default for TranslateConfig {
    fn default() -> Self {
        Self {
            enabled: vec!["ai".into(), "baidu".into()],
            default: "ai".into(),
            order: Vec::new(),
            credentials: std::collections::BTreeMap::new(),
            app_id: String::new(),
            app_key: String::new(),
            deepl_key: String::new(),
        }
    }
}

impl TranslateConfig {
    /// 旧版平铺凭据 → credentials map（服务已有凭据时不覆盖）。返回是否发生
    /// 了迁移，调用方据此回写文件。此后 legacy 字段恒为空、不再参与序列化
    fn migrate_legacy_credentials(&mut self) -> bool {
        let mut migrated = false;
        if !self.app_id.is_empty() || !self.app_key.is_empty() {
            let e = self.credentials.entry("baidu".into()).or_default();
            if e.app_id.is_empty() {
                e.app_id = self.app_id.clone();
            }
            if e.key.is_empty() {
                e.key = self.app_key.clone();
            }
            self.app_id.clear();
            self.app_key.clear();
            migrated = true;
        }
        if !self.deepl_key.is_empty() {
            let e = self.credentials.entry("deepl".into()).or_default();
            if e.key.is_empty() {
                e.key = self.deepl_key.clone();
            }
            self.deepl_key.clear();
            migrated = true;
        }
        migrated
    }
}

/// 用户自定义 AI 动作。默认提示词文本只活在 TS 层（src/shared/actions.ts），
/// Rust 侧只搬运用户自己写的那份——所以这里没有"内置默认"的影子，
/// 新增动作类型无需改 Rust（符合「Rust 管不变的，TS 管多变的」）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomAction {
    /// 前缀 "c:" 与内置动作 id 隔离
    pub id: String,
    /// 胶囊显示名（建议 ≤6 字）
    pub name: String,
    /// system 提示词；空 = 未配置，前端拒绝执行
    pub prompt: String,
    pub enabled: bool,
    /// 自定义图标：lucide 组件名（TS shared/icons.tsx 名单）；None = 前端默认 Sparkles
    pub icon: Option<String>,
    /// 预留：挂到某内置动作的二级展开列表（变体挂载），当前未使用
    pub under: Option<String>,
}

impl Default for CustomAction {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            prompt: String::new(),
            enabled: true,
            icon: None,
            under: None,
        }
    }
}

/// 本地朗读配置：存「用哪个音色 + 功能开关」，模型与引擎是否就绪由文件系统判定
/// （src/speech.rs::tts_status），不落配置——删掉模型目录即回到未安装态
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TtsConfig {
    /// 中文默认音色（Kokoro voices.bin 的 speaker id）
    pub zh_voice: u32,
    /// 英文默认音色
    pub en_voice: u32,
    /// 朗读功能开关：关闭即自动卸载音色包（删引擎与模型）并隐藏朗读入口
    pub enabled: bool,
    /// 语速（引擎 length-scale 系数）：1.2 慢 / 1.0 正常 / 0.85 快，设置页三档
    pub speed: f64,
}

impl Default for TtsConfig {
    fn default() -> Self {
        // 3 = zf_001（中文女声），0 = af_maple（美式女声）
        Self {
            zh_voice: 3,
            en_voice: 0,
            enabled: true,
            speed: 1.0,
        }
    }
}

/// Obsidian 接入配置（docs/07）：vault 文件直写——划词/识图/结果按模板落进 vault。
/// vault_path 为空 = 未接入，相关动作不出现。追加为无状态一次性送达，不建队列。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ObsidianConfig {
    /// vault 根目录（空 = 未接入）
    pub vault_path: String,
    /// 日记子目录（相对 vault 根；空 = 根目录）
    pub daily_folder: String,
    /// 日记文件名格式（默认 yyyy-MM-DD，与 Obsidian Daily Notes 插件约定互认）
    pub daily_file_name: String,
    /// 任务目标文件（相对 vault；空 = 写入当日日记）
    pub task_file: String,
    /// 知识卡目录（相对 vault）
    pub card_folder: String,
    /// 摘录块模板（变量 {text}/{source}/{time}/{date}/{link}）
    pub excerpt_template: String,
    /// 任务行模板（变量 {text}/{due}/{dueTag}/{link}）
    pub task_template: String,
    /// 知识卡内容模板（变量 {text}/{source}/{time}/{date}/{link}）
    pub card_template: String,
}

impl Default for ObsidianConfig {
    fn default() -> Self {
        Self {
            vault_path: String::new(),
            daily_folder: String::new(),
            daily_file_name: "yyyy-MM-DD".into(),
            task_file: String::new(),
            card_folder: "Cards".into(),
            excerpt_template: "- **{time}** · {source}\n  > {text}\n  > {link}".into(),
            task_template: "- [ ] {text} {dueTag}".into(),
            // 知识卡用 Obsidian callout（[!quote] 素色框）：词头作标题，正文与链接
            // 逐行带 > 前缀落在框内；变量 {title}/{text}/{date}/{time}/{source}/{link}
            card_template: "> [!quote] {title}\n> {text}\n> {link}".into(),
        }
    }
}

/// Anki 接入配置（docs/08）：经 AnkiConnect 本地 HTTP 建卡——划词/结果一键成卡。
/// deck 为空 = 未接入，相关动作不出现。无状态一次性送达：写入本地集合即完，
/// 不建队列、不做同步（多端同步归 Anki 自身）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AnkiConfig {
    /// AnkiConnect 地址（默认本机 8765；Rust 侧仅允许回环地址）
    pub connect_url: String,
    /// 默认牌组（空 = 未接入）
    pub deck: String,
    /// ⌄ 菜单牌组列表缓存（连接测试时实拉 deckNames 存入）
    pub decks: Vec<String>,
    /// 笔记类型列表缓存（连接测试时实拉 modelNames 存入；设置页下拉用）
    pub models: Vec<String>,
    /// 笔记类型（addNote 的 modelName）
    pub model_name: String,
    /// 标签模板（空格分隔；变量 {date}/{source}）
    pub tags: String,
    /// 主按钮默认卡型：auto = 按划词长短自动选；word = 单词卡；content = 内容卡
    /// （仅配套两种类型齐备时生效；⌄ 菜单显式指定始终优先）
    pub default_card: String,
}

impl Default for AnkiConfig {
    fn default() -> Self {
        Self {
            connect_url: "http://127.0.0.1:8765".into(),
            deck: String::new(),
            decks: Vec::new(),
            models: Vec::new(),
            model_name: "Basic".into(),
            tags: "magpie {date}".into(),
            default_card: "auto".into(),
        }
    }
}

/// 识图配置页的能力开关。前四个是「改由模型处理」路由开关（全 false = 识图恒走
/// 本地识别；资格判定 = 对应开关开 + 默认模型服务已配置密钥，见 ocr.rs::vision_ready），
/// qr 例外：二维码是纯本机解码（零模型额度），此开关只控制入口显隐。
/// Default 手写而非 derive：qr 须默认 true（现状行为），其余默认 false
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VisionFlags {
    /// 识图取字（含访达选图）：模型直接提取图中文字
    pub ocr: bool,
    /// 识图翻译：模型看图直接输出译文
    pub translate: bool,
    /// 识图解释：模型看图直接解释
    pub explain: bool,
    /// 识图总结：模型看图直接输出要点
    pub summarize: bool,
    /// 二维码入口显隐（截图胶囊「二维码」动作 + 结果面板二维码区）。
    /// 不参与 vision_ready 模型路由——解码恒本机执行
    pub qr: bool,
}

impl Default for VisionFlags {
    fn default() -> Self {
        Self {
            ocr: false,
            translate: false,
            explain: false,
            summarize: false,
            qr: true,
        }
    }
}

/// 离线词典配置（ADR-12）：只指向**已存在于用户本机**的词库文件——拾趣只读
/// 不写、不下载、不随安装包分发（词库数据许可均为 CC BY-SA 4.0，见 ADR-12）。
/// db_path 为空 = 用户未手动选择，由 dict::store 自动探测兼容词典应用的默认位置；
/// zh_en_path 指向由 CC-CEDICT 官方文本转换而来的汉→英 SQLite，无自动探测
///（本机路径因人而异，且拾趣不替用户下载/写盘）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DictConfig {
    pub db_path: String,
    #[serde(default)]
    pub zh_en_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub providers: Vec<Provider>,
    pub default_provider_id: String,
    pub actions: Actions,
    pub action_order: Vec<String>,
    /// 识图用模型处理：四个能力分别开关（识别文字/翻译/解释/总结直接看图，
    /// 不先本地取字）。默认全关 = 恒走本地识别；开启且默认模型服务已配置
    /// 密钥即生效（见 ocr.rs::vision_ready）
    #[serde(default)]
    pub vision: VisionFlags,
    /// 用户自定义 AI 动作（id 混排在 action_order 中）
    #[serde(default)]
    pub custom_actions: Vec<CustomAction>,
    /// 暂存架专属自定义 AI 动作（与胶囊池分池：批处理与单条的提示词语义不同，
    /// id 前缀 "s:"，顺序存 shelf_action_order）
    #[serde(default)]
    pub shelf_custom_actions: Vec<CustomAction>,
    /// 浮动胶囊固定显示的动作数（超出部分收进右侧「⌄N」面板）
    pub capsule_show_count: usize,
    pub search_engines: Vec<SearchEngine>,
    /// 默认引擎（浮动条「搜索」单击直达），值为 SearchEngine.name
    pub default_search: String,
    /// 翻译动作的服务配置
    pub translate: TranslateConfig,
    /// AI 动作提示词覆盖表（key = 动作 id）。只存用户自定义值：缺省即跟随内置默认，
    /// 「恢复默认」= 删除该 key，而不是把当时的默认文本写回去（内置默认升级后仍能取到新版）。
    /// 默认文本本身只在 TS 层维护（src/shared/actions.ts DEFAULT_PROMPTS）。
    #[serde(default)]
    pub action_prompts: HashMap<String, String>,
    /// 是否在 macOS Dock 显示图标（关 = 纯菜单栏常驻模式）
    pub show_dock_icon: bool,
    /// 登录时自动启动（LaunchAgent；UI 开关经 set_launch_at_login 同步 OS 状态）
    pub launch_at_login: bool,
    /// 识图取字全局快捷键（如 "Alt+O"、"CmdOrCtrl+Shift+O"）；空串 = 禁用
    pub ocr_shortcut: String,
    /// 识图翻译全局快捷键（截图→识别→默认翻译服务）；空串 = 禁用
    #[serde(default = "default_ocr_translate_shortcut")]
    pub ocr_translate_shortcut: String,
    /// 识图解释全局快捷键（截图→识别→AI 解释）；空串 = 禁用
    #[serde(default = "default_ocr_explain_shortcut")]
    pub ocr_explain_shortcut: String,
    /// 识图总结全局快捷键（截图→识别→AI 总结）；空串 = 禁用
    #[serde(default = "default_ocr_summarize_shortcut")]
    pub ocr_summarize_shortcut: String,
    /// 访达选图取字全局快捷键（选图片文件→识别）；空串 = 禁用
    #[serde(default = "default_file_ocr_shortcut")]
    pub file_ocr_shortcut: String,
    /// 暂存架全局快捷键（显示 / 隐藏内容暂存架）；空串 = 禁用
    #[serde(default = "default_shelf_shortcut")]
    pub shelf_shortcut: String,
    pub app_blacklist: Vec<String>,
    /// 兼容取词允许清单（仅 Windows，ADR-05 对位）：用户逐应用授权的「读不到选区时
    /// 借用一次复制」名单。空 = 兼容模式绝不发按键。条目与应用标识同一套语义
    /// （Windows = exe 文件名，按进程路径小写子串匹配）
    #[serde(default)]
    pub compat_apps: Vec<String>,
    pub debounce_ms: u64,
    /// 划词功能总开关（托盘菜单控制）：false = 划词捕获完全禁用，不弹胶囊
    #[serde(default = "default_capture_enabled")]
    pub capture_enabled: bool,
    /// 是否启用「按住辅助键才划词弹出」（issue #14）：false = 选中即弹（默认）。
    /// 与辅助键位拆成两项独立配置，便于适配不同用户习惯与避免快捷键冲突。
    #[serde(default)]
    pub capture_assist_enabled: bool,
    /// 辅助键位：用户录制的单个修饰键，规范名 "Alt"(Windows Alt/macOS Option，
    /// 默认) | "Ctrl" | "Shift" | "Cmd"(macOS ⌘ / Windows Win)。只认修饰键——
    /// 按住普通键拖选会连续输入字符污染文档，且捕获层的键盘监听止于修饰键
    /// 与 Esc（隐私边界），不为本功能扩张。
    #[serde(default = "default_capture_assist_key")]
    pub capture_assist_key: String,
    /// 旧版二选一模式，仅为一次性迁移保留：读出 "ctrl" 后转成上面两项，
    /// 之后不再落盘（skip_serializing），避免新旧两份配置同时生效。
    #[serde(default = "default_capture_mode", skip_serializing)]
    pub capture_mode: String,
    /// Obsidian 接入（docs/07）：vault 直写配置
    #[serde(default)]
    pub obsidian: ObsidianConfig,
    /// Anki 接入（docs/08）：AnkiConnect 建卡配置
    #[serde(default)]
    pub anki: AnkiConfig,
    /// 离线词典（ADR-12）：指向本机已有词库文件；未设置且探测不到 = 词典动作不出现
    #[serde(default)]
    pub dict: DictConfig,
    /// 结果窗口上次位置（逻辑坐标）：关闭后下次（含重启）在同位置出现
    #[serde(default)]
    pub result_window_pos: Option<[f64; 2]>,
    /// 结果窗口用户自定义尺寸：宽度即内容宽度，高度为内容自适应上限
    #[serde(default)]
    pub result_window_size: Option<[f64; 2]>,
    /// 结果窗口「钉住」偏好：用户在面板上最后一次点钉/取消钉的选择，跨重启保留。
    /// 默认钉住——识图与划词导流的结果是多步操作（看原文/跑动作/复制），
    /// 点空即消失会打断流程
    #[serde(default = "default_true")]
    pub result_window_pinned: bool,
    /// 应用外观："auto"（跟随系统，默认）| "light" | "dark"
    #[serde(default)]
    pub appearance: String,
    /// 界面语言："auto"（跟随系统：中文系统→中文、其余→英文；默认）| "zh" | "en"
    #[serde(default = "default_ui_locale")]
    pub ui_locale: String,
    /// 智能提取：「提取信息」面板中日期/地点等语义信息优先由 AI 理解
    ///（需已配置默认模型服务）；关闭或未配置时走系统识别（NSDataDetector/NLTagger）
    #[serde(default = "default_true")]
    pub smart_extract: bool,
    /// 启动时后台自动检查新版本（ADR-11）；关闭后仅关于页手动检查，不做静默安装
    #[serde(default = "default_true")]
    pub auto_update_check: bool,
    /// 本地朗读：默认中英文音色（模型是否安装由 speech.rs 判定，不进配置）
    #[serde(default)]
    pub tts: TtsConfig,
    /// 暂存架动作行的显示开关（key = 动作 id：内置 shelfSummarize / shelfCompare /
    /// shelfTable / copy；缺省 = 显示）。暂存架自定义动作的开关存动作对象自身
    /// （shelf_custom_actions[].enabled），不进这张表
    #[serde(default)]
    pub shelf_actions: HashMap<String, bool>,
    /// 暂存架动作行顺序（未列出的按默认顺序追加末尾）
    #[serde(default)]
    pub shelf_action_order: Vec<String>,
    /// 暂存架容量（条）：超出按 FIFO 移除最早的一条。默认 30，运行时钳制在
    /// shelf::MIN_CAPACITY..=shelf::MAX_CAPACITY
    #[serde(default = "default_shelf_capacity")]
    pub shelf_capacity: usize,
    /// 架窗宽度（逻辑 px）：用户拖左缘调宽、记忆落盘；默认 320，运行时钳制在
    /// shelf::MIN_WIDTH..=shelf::MAX_WIDTH。高度不由它管（内容测量回填）
    #[serde(default = "default_shelf_width")]
    pub shelf_width: f64,
}

fn default_shelf_capacity() -> usize {
    crate::shelf::DEFAULT_CAPACITY
}

fn default_shelf_width() -> f64 {
    crate::shelf::DEFAULT_WIDTH
}

fn default_true() -> bool {
    true
}

fn default_ocr_translate_shortcut() -> String {
    "Alt+T".into()
}

fn default_ocr_explain_shortcut() -> String {
    "Alt+E".into()
}

fn default_ocr_summarize_shortcut() -> String {
    "Alt+D".into()
}

fn default_file_ocr_shortcut() -> String {
    "Alt+F".into()
}

fn default_shelf_shortcut() -> String {
    "Alt+B".into()
}

fn default_appearance() -> String {
    "auto".into()
}

fn default_ui_locale() -> String {
    "auto".into()
}

fn default_capture_mode() -> String {
    "always".into()
}

/// 辅助键出厂默认：Alt（macOS 上显示 Option/⌥），与 issue #14 作者建议一致。
fn default_capture_assist_key() -> String {
    "Alt".into()
}

fn default_capture_enabled() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        let p = Provider::default();
        Self {
            providers: vec![p.clone()],
            default_provider_id: p.id,
            actions: Actions::default(),
            action_order: vec![
                "translate".into(),
                "explain".into(),
                "summarize".into(),
                "copy".into(),
                "search".into(),
            ],
            custom_actions: Vec::new(),
            shelf_custom_actions: Vec::new(),
            vision: VisionFlags::default(),
            capsule_show_count: 4,
            search_engines: default_engines(),
            default_search: "百度".into(),
            translate: TranslateConfig::default(),
            action_prompts: HashMap::new(),
            show_dock_icon: false,
            launch_at_login: false,
            ocr_shortcut: "Alt+S".into(),
            ocr_translate_shortcut: default_ocr_translate_shortcut(),
            ocr_explain_shortcut: default_ocr_explain_shortcut(),
            ocr_summarize_shortcut: default_ocr_summarize_shortcut(),
            file_ocr_shortcut: default_file_ocr_shortcut(),
            shelf_shortcut: default_shelf_shortcut(),
            app_blacklist: Vec::new(),
            compat_apps: Vec::new(),
            debounce_ms: 200,
            capture_enabled: default_capture_enabled(),
            capture_assist_enabled: false,
            capture_assist_key: default_capture_assist_key(),
            capture_mode: default_capture_mode(),
            obsidian: ObsidianConfig::default(),
            anki: AnkiConfig::default(),
            dict: DictConfig::default(),
            result_window_pos: None,
            result_window_size: None,
            result_window_pinned: true,
            appearance: default_appearance(),
            ui_locale: default_ui_locale(),
            smart_extract: true,
            auto_update_check: true,
            tts: TtsConfig::default(),
            shelf_actions: HashMap::new(),
            shelf_action_order: Vec::new(),
            shelf_capacity: default_shelf_capacity(),
            shelf_width: default_shelf_width(),
        }
    }
}

pub struct SettingsPath(pub PathBuf);

fn config_path(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = fs::create_dir_all(&dir);
    dir.join("settings.json")
}

/// 一次性迁移：identifier 由 app.shici.desktop 改为 app.magpie.desktop 后，
/// 首次启动把旧目录的 settings.json 复制到新目录，用户已配置的密钥/引擎无缝衔接。
fn migrate_legacy_config(app: &AppHandle, path: &std::path::Path) {
    if path.exists() {
        return;
    }
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let Some(legacy_dir) = dir.parent() else {
        return;
    };
    let legacy = legacy_dir.join("app.shici.desktop/settings.json");
    if legacy.exists() {
        if fs::copy(&legacy, path).is_ok() {
            crate::capture::debug_log("已从旧目录迁移 settings.json（app.shici.desktop → app.magpie.desktop）");
        }
    }
}

pub fn init(app: &AppHandle) {
    let path = config_path(app);
    migrate_legacy_config(app, &path);
    let mut settings = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
        .unwrap_or_default();
    // 旧版平铺翻译凭据一次性搬进 credentials map 并回写（升级迁移）：
    // 此后凭据只存 map，legacy 字段不再落盘
    let mut dirty = settings.translate.migrate_legacy_credentials();
    // 旧版 capture_mode="ctrl" 转成「启用辅助键 + Ctrl」两项（issue #14）：
    // 迁移后 capture_mode 因 skip_serializing 不再落盘，下次启动读到默认
    // "always"，不会重复迁移。旧 "always" 无需动作（新开关默认 false 即等价）。
    if settings.capture_mode == "ctrl" {
        settings.capture_assist_enabled = true;
        settings.capture_assist_key = "Ctrl".into();
        settings.capture_mode = "always".into();
        dirty = true;
    }
    if dirty {
        if let Ok(json) = serde_json::to_string_pretty(&settings) {
            let _ = fs::write(&path, json);
        }
    }
    app.manage(Mutex::new(settings));
    app.manage(SettingsPath(path));
}

pub fn current(app: &AppHandle) -> Settings {
    app.state::<Mutex<Settings>>().lock().unwrap().clone()
}

/// 黑名单命中：bundle id 精确匹配（大小写不敏感）或进程路径 contains（兼容手动进程名/旧 .app 条目）
pub fn is_blacklisted(app: &AppHandle, proc_path: &str, bundle_id: Option<&str>) -> bool {
    let s = current(app);
    let p = proc_path.to_lowercase();
    let bid = bundle_id.map(|b| b.to_lowercase());
    s.app_blacklist.iter().any(|b| {
        let b = b.trim().to_lowercase();
        if b.is_empty() {
            return false;
        }
        if let Some(bid) = &bid {
            if *bid == b {
                return true;
            }
        }
        p.contains(&b)
    })
}

/// 兼容取词允许清单命中判定。匹配语义与黑名单一致（小写、子串）：Windows 侧应用
/// 标识就是 exe 文件名，应用移动或重装后仍能命中。
/// 刻意做成不读 AppHandle 的纯函数——它是「是否向别人的应用发按键借用复制」的判据，
/// 杀伤性动作的闸门必须能单测。
/// 仅 Windows 兼容取词路径使用（调用方在 cfg(windows) 文件内）；定义随门控走，
/// mac 构建不编译，免得 dead_code 警告（单测随函数同门控）
#[cfg(windows)]
pub fn compat_allows(settings: &Settings, proc_path: &str) -> bool {
    let p = proc_path.to_lowercase();
    settings.compat_apps.iter().any(|a| {
        let a = a.trim().to_lowercase();
        !a.is_empty() && p.contains(&a)
    })
}

#[tauri::command]
pub fn get_settings(state: tauri::State<'_, Mutex<Settings>>) -> Settings {
    state.lock().unwrap().clone()
}

/// 更新单个设置并落盘（低频调用，如结果窗口位置记忆）
pub fn patch<F: FnOnce(&mut Settings)>(app: &AppHandle, f: F) {
    let state = app.state::<Mutex<Settings>>();
    let mut settings = state.lock().unwrap();
    f(&mut settings);
    if let Ok(json) = serde_json::to_string_pretty(&*settings) {
        let path = app.state::<SettingsPath>().0.clone();
        let _ = fs::write(&path, json);
    }
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: tauri::State<'_, Mutex<Settings>>,
    mut settings: Settings,
) -> Result<(), String> {
    // 「钉住」偏好只由结果面板的钉按钮写入（见 floating::set_ocr_pinned）：
    // 设置页持有的快照可能早于用户最后一次点钉，直接落盘会把选择冲掉
    settings.result_window_pinned = state.lock().unwrap().result_window_pinned;
    // 快捷键注册有副作用（全局占用 + 重建托盘菜单 + 逐条日志），只有快捷键
    // 字段真的变了才重注册——改音色/主题这类保存不该刷一遍「快捷键已注册」
    let shortcuts_changed = {
        let prev = state.lock().unwrap();
        prev.ocr_shortcut != settings.ocr_shortcut
            || prev.ocr_translate_shortcut != settings.ocr_translate_shortcut
            || prev.ocr_explain_shortcut != settings.ocr_explain_shortcut
            || prev.ocr_summarize_shortcut != settings.ocr_summarize_shortcut
            || prev.file_ocr_shortcut != settings.file_ocr_shortcut
            || prev.shelf_shortcut != settings.shelf_shortcut
    };
    // 「暂存」动作 true → false：隐藏架窗（内容保留，见 shelf::disable_shelf）。
    // 开关的唯一真相是划词页动作卡里的那个，暂存架页没有第二个总开关
    let shelf_disabled = {
        let prev = state.lock().unwrap();
        prev.actions.shelf && !settings.actions.shelf
    };
    // 暂存架容量变化：立即按新容量裁剪（否则要等下一次入架才生效）
    let shelf_capacity_changed = {
        let prev = state.lock().unwrap();
        prev.shelf_capacity != settings.shelf_capacity
    };
    let path = app.state::<SettingsPath>().0.clone();
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| e.to_string())?;
    *state.lock().unwrap() = settings;
    if shelf_disabled {
        crate::shelf::disable_shelf(&app);
    }
    if shelf_capacity_changed {
        crate::shelf::apply_capacity(&app);
    }
    // Dock 图标显隐即时生效（完整闭环：改 → 存 → 所有消费端联动）
    #[cfg(target_os = "macos")]
    {
        let show = app.state::<Mutex<Settings>>().lock().unwrap().show_dock_icon;
        let policy = if show {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        let _ = app.set_activation_policy(policy);
    }
    let _ = app.emit("settings://changed", ());
    // 识图类全局快捷键即时生效（改键/清空禁用都会重新注册）
    if shortcuts_changed {
        crate::apply_ocr_shortcuts(&app);
    }
    Ok(())
}

/// 应用外观到原生窗口层（NSAppearance，影响原生材质）并广播给所有 webview
/// （前端挂/摘 html class 切换 CSS 变量）。
/// "auto" = 撤销强制：原生跟随系统，CSS 走 prefers-color-scheme 媒体查询
pub fn apply_appearance(app: &AppHandle) {
    let theme = current(app).appearance;
    let native = match theme.as_str() {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    };
    for (_, win) in app.webview_windows() {
        let _ = win.set_theme(native);
    }
    let _ = app.emit("theme://appearance", theme);
}

#[tauri::command]
pub fn set_appearance(app: AppHandle, theme: String) {
    if !matches!(theme.as_str(), "auto" | "light" | "dark") {
        return;
    }
    patch(&app, |s| s.appearance = theme);
    apply_appearance(&app);
}

// 修饰键位掩码：两个平台的捕获层按各自的虚拟键码/键码换算成这一套位，
// 只把「当前按住哪些修饰键」随 Selection 事件报上来；是否弹出由 worker 读
// 配置比对（判定集中在 spawn_worker，无需检测线程持有 AppHandle 或读配置）。
// Alt 位同时表示 Windows Alt 与 macOS Option（同一物理键）。
pub const MOD_ALT: u8 = 1 << 0;
pub const MOD_CTRL: u8 = 1 << 1;
pub const MOD_SHIFT: u8 = 1 << 2;
pub const MOD_CMD: u8 = 1 << 3;

/// 辅助键规范名 → 掩码位。未知值回退 Alt：配置被手改坏时保持默认行为，
/// 而不是让功能彻底失效。
pub fn assist_key_mask(key: &str) -> u8 {
    match key {
        "Ctrl" => MOD_CTRL,
        "Shift" => MOD_SHIFT,
        "Cmd" => MOD_CMD,
        _ => MOD_ALT, // "Alt" 及未知值
    }
}

/// 兼容桥：旧「划词弹出模式」命令（"always"/"ctrl"）。新 UI 走 save_settings
/// 整包落盘，但托盘/脚本若仍调用本命令，仍映射到新的「开关 + 键位」两项。
#[tauri::command]
pub fn set_capture_mode(app: AppHandle, mode: String) {
    match mode.as_str() {
        "always" => patch(&app, |s| s.capture_assist_enabled = false),
        "ctrl" => patch(&app, |s| {
            s.capture_assist_enabled = true;
            s.capture_assist_key = "Ctrl".into();
        }),
        _ => {}
    }
}

/// 划词功能总开关（托盘菜单 checkbox 调用）：切换后重建托盘菜单更新勾选状态
#[tauri::command]
pub fn toggle_capture_enabled(app: AppHandle) {
    patch(&app, |s| s.capture_enabled = !s.capture_enabled);
    crate::rebuild_tray_menu(&app);
}

/// 界面语言切换：校验 → 落盘 → 更新 Rust 侧现行语言 → 广播偏好 → 托盘重建。
/// 广播的是偏好值而非生效值——auto 下 TS 侧按 navigator.language、Rust 侧按
/// sys-locale 各自解析，规则同源（i18n::resolve_auto）
#[tauri::command]
pub fn set_ui_locale(app: AppHandle, locale: String) {
    if !matches!(locale.as_str(), "auto" | "zh" | "en") {
        return;
    }
    patch(&app, |s| s.ui_locale = locale.clone());
    crate::i18n::set_active(crate::i18n::effective_from_pref(&locale));
    let _ = app.emit("locale://changed", locale);
    // 托盘菜单文案随语言重建（与快捷键变更后重建同一先例）
    let _ = crate::rebuild_tray_menu(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn compat_list_matches_exe_name_case_insensitively() {
        let s = Settings {
            compat_apps: vec!["Zed.exe".into()],
            ..Default::default()
        };
        assert!(compat_allows(&s, r"E:\Tool\Zed\zed.exe"));
        assert!(!compat_allows(&s, r"C:\Windows\System32\notepad.exe"));
    }

    /// 空名单 = 兼容模式绝不发按键；空白条目不算命中（输入框清空不该放行杀伤动作）
    #[test]
    #[cfg(windows)]
    fn compat_list_never_matches_when_empty_or_blank() {
        assert!(!compat_allows(&Settings::default(), r"E:\Tool\Zed\zed.exe"));
        let blank = Settings {
            compat_apps: vec!["  ".into(), "".into()],
            ..Default::default()
        };
        assert!(!compat_allows(&blank, r"E:\Tool\Zed\zed.exe"));
    }

    /// issue #14：辅助键规范名 → 掩码；未知值必须回退默认 Alt，避免配置损坏时功能全失效
    #[test]
    fn assist_key_mask_maps_every_key_and_falls_back_to_alt() {
        assert_eq!(assist_key_mask("Alt"), MOD_ALT);
        assert_eq!(assist_key_mask("Ctrl"), MOD_CTRL);
        assert_eq!(assist_key_mask("Shift"), MOD_SHIFT);
        assert_eq!(assist_key_mask("Cmd"), MOD_CMD);
        assert_eq!(assist_key_mask("option"), MOD_ALT);
        assert_eq!(assist_key_mask(""), MOD_ALT);
    }

    /// issue #26：快捷键清除后存的是空串，空串 = 禁用。它必须能原样活过一次
    /// 写盘再读回——serde 的 default 只在字段**缺失**时生效，不能把显式的空串
    /// 换回出厂键位（否则清除在下次启动时静默失效）。
    #[test]
    fn cleared_shortcut_survives_save_and_reload() {
        let mut cleared = Settings::default();
        cleared.ocr_translate_shortcut = "".into();
        cleared.ocr_explain_shortcut = "  ".into();
        let json = serde_json::to_string(&cleared).unwrap();
        let reloaded: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(reloaded.ocr_translate_shortcut, "");
        assert_eq!(reloaded.ocr_explain_shortcut, "  ");
        // 未清除的槽位不受牵连
        assert_eq!(reloaded.ocr_shortcut, Settings::default().ocr_shortcut);
        assert_eq!(reloaded.ocr_summarize_shortcut, "Alt+D");

        // 字段缺失（旧版配置文件）才走 default：出厂键位
        let legacy = serde_json::json!({
            "ocrShortcut": "Alt+S",
            "appBlacklist": []
        });
        let from_legacy: Settings = serde_json::from_value(legacy).unwrap();
        assert_eq!(from_legacy.ocr_translate_shortcut, "Alt+T");
    }

    /// 出厂默认：不启用辅助键 = 选中即弹，与旧 "always" 行为一致
    #[test]
    fn capture_assist_defaults_to_disabled_with_alt_key() {
        let s = Settings::default();
        assert!(!s.capture_assist_enabled);
        assert_eq!(s.capture_assist_key, "Alt");
    }
}
