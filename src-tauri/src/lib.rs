mod clipboard;
mod filedrop;
mod mousehook;
mod screenshot;
mod textdrag;
mod thumbs;

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, Submenu},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Wry,
};

/// 卡片大小，与前端 Layout 对应。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SizeKey {
    Small,
    Medium,
    Large,
}

impl SizeKey {
    pub fn from_str(s: &str) -> SizeKey {
        match s {
            "small" => SizeKey::Small,
            "medium" => SizeKey::Medium,
            "large" => SizeKey::Large,
            _ => SizeKey::Small,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            SizeKey::Small => "small",
            SizeKey::Medium => "medium",
            SizeKey::Large => "large",
        }
    }
    pub fn scale(&self) -> f64 {
        match self {
            SizeKey::Small => 0.6,
            SizeKey::Medium => 0.8,
            SizeKey::Large => 1.0,
        }
    }
    /// 条带高度：photoMaxHeight(104*scale) + 118，与前端一致。
    /// 118 的余量要容下卡片两行文件名 + Dock 放大 1.2 后的卡片底部，
    /// 否则鼠标移入放大时卡片底部会被窗口裁掉（小档最紧张）。
    pub fn panel_height(&self) -> f64 {
        (104.0 * self.scale()).round() + 118.0
    }
}

pub struct AppState {
    pub size: Mutex<SizeKey>,
    /// 隐藏入口卡片开关（托盘菜单勾选态的内存事实源）。
    /// 不能依赖菜单项 is_checked()：Windows 点击时系统会先自动翻转勾选态，
    /// 读到的已是新值，取反会得到旧值（点了没反应）。这里显式维护并显式 set_checked
    pub hide_entry_cards: Mutex<bool>,
    /// 界面语言（"zh" / "en"）：托盘菜单与前端共用的内存事实源。
    /// None = 未持久化过，按系统地区推断（zh-* → zh，其它 → en）
    pub lang: Mutex<Option<String>>,
}

/// 把主窗口铺满主显示器顶部。
pub fn place_window(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let size = app.state::<AppState>();
    let h = size.size.lock().unwrap().panel_height();
    if let Ok(Some(mon)) = win.primary_monitor() {
        let PhysicalSize { width, .. } = *mon.size();
        let pos = mon.position();
        let scale = mon.scale_factor();
        // 全屏宽度（物理），高度用逻辑值换算为物理。
        let _ = win.set_size(PhysicalSize::new(width, (h * scale).round() as u32));
        let _ = win.set_position(PhysicalPosition::new(pos.x, pos.y));
    } else {
        let _ = win.set_size(PhysicalSize::new(1280, h as u32));
    }
}

fn state_path(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_data_dir().unwrap();
    let _ = fs::create_dir_all(&dir);
    dir.join("state.json")
}

/// 持久化条目：兼容旧的纯路径字符串格式。
/// - 文件 / 文件夹卡片：{ path, source }
/// - 便笺卡片：{ note_id }（正文存在 notes 里，卡片只是挂在绳上的一份视图）
/// - 待办卡片：{ todo_id }（内容存在 todos 里）
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(untagged)]
enum PersistedItem {
    Full {
        path: String,
        #[serde(default)]
        source: String,
    },
    Note {
        #[serde(alias = "noteId")]
        note_id: String,
    },
    Todo {
        #[serde(alias = "todoId")]
        todo_id: String,
    },
    Countdown {
        #[serde(alias = "countdownId")]
        countdown_id: String,
    },
    Path(String),
}

impl PersistedItem {
    fn path(&self) -> Option<&str> {
        match self {
            PersistedItem::Full { path, .. } => Some(path),
            PersistedItem::Path(p) => Some(p),
            PersistedItem::Note { .. } | PersistedItem::Todo { .. } => None,
            PersistedItem::Countdown { .. } => None,
        }
    }
    fn note_id(&self) -> Option<&str> {
        match self {
            PersistedItem::Note { note_id } => Some(note_id),
            _ => None,
        }
    }
    fn todo_id(&self) -> Option<&str> {
        match self {
            PersistedItem::Todo { todo_id } => Some(todo_id),
            _ => None,
        }
    }
    fn countdown_id(&self) -> Option<&str> {
        match self {
            PersistedItem::Countdown { countdown_id } => Some(countdown_id),
            _ => None,
        }
    }
    /// drag = 拖拽进入；其余一律视为剪贴板。
    fn source(&self) -> &str {
        match self {
            PersistedItem::Full { source, .. } if source == "drag" => "drag",
            _ => "clip",
        }
    }
}

/// 便笺（笔记本数据），与绳子上的卡片独立：卡片取下不影响便笺本体。
#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct PersistedNote {
    id: String,
    #[serde(default)]
    text: String,
    #[serde(default, alias = "updatedAt")]
    updated_at: i64,
    #[serde(default, alias = "createdAt")]
    created_at: i64,
    /// 置顶：固定到笔记本列表顶部
    #[serde(default)]
    pinned: bool,
}

/// 待办（笔记本数据），与绳子上的卡片独立：卡片取下不影响待办本体。
#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct PersistedTodo {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    text: String,
    #[serde(default, alias = "startAt")]
    start_at: i64,
    #[serde(default, alias = "endAt")]
    end_at: i64,
    #[serde(default)]
    repeat: bool,
    #[serde(default, alias = "remindStart")]
    remind_start: Option<i64>,
    #[serde(default, alias = "remindEnd")]
    remind_end: Option<i64>,
    #[serde(default)]
    done: bool,
    #[serde(default, alias = "updatedAt")]
    updated_at: i64,
    #[serde(default, alias = "createdAt")]
    created_at: i64,
    #[serde(default)]
    pinned: bool,
}

/// 另存为时落地的便笺 txt（文件名由前端按内容前 10 字 + 序号算出）。
#[derive(serde::Deserialize)]
struct NoteFile {
    name: String,
    text: String,
}

/// 倒计时（笔记本数据），与绳子上的卡片独立：卡片取下不影响倒计时本体。
#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct PersistedCountdown {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    text: String,
    #[serde(default, alias = "endAt")]
    end_at: i64,
    #[serde(default, alias = "updatedAt")]
    updated_at: i64,
    #[serde(default, alias = "createdAt")]
    created_at: i64,
    #[serde(default)]
    pinned: bool,
}

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct Persisted {
    #[serde(default)]
    items: Vec<PersistedItem>,
    size: Option<String>,
    /// 隐藏晾衣绳上的特殊入口卡片（便笺管理入口），托盘菜单勾选
    #[serde(default, alias = "hideEntryCards")]
    hide_entry_cards: bool,
    /// 自动挂载图片：是否监听剪贴板（截图 / 复制图片自动挂绳），默认关闭
    #[serde(default, alias = "autoMountImages")]
    auto_mount_images: bool,
    /// 触发区域（托盘「选择触发区域」）：屏幕宽度比例区间 [start, end]，缺省全宽
    #[serde(default, alias = "triggerRange")]
    trigger_range: Option<(f64, f64)>,
    /// 界面语言（"zh" / "en"），缺省按系统地区推断
    #[serde(default)]
    lang: Option<String>,
    #[serde(default)]
    notes: Vec<PersistedNote>,
    #[serde(default)]
    todos: Vec<PersistedTodo>,
    #[serde(default)]
    countdowns: Vec<PersistedCountdown>,
}

fn read_state(app: &AppHandle) -> Persisted {
    fs::read_to_string(state_path(app))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_state(app: &AppHandle, p: &Persisted) {
    let _ = fs::write(
        state_path(app),
        serde_json::to_string_pretty(p).unwrap_or_default(),
    );
}

// ---------- 命令 ----------

#[tauri::command]
fn get_state(app: AppHandle) -> serde_json::Value {
    let p = read_state(&app);
    serde_json::json!({
        "items": p.items.iter().map(|i| serde_json::json!({
            "path": i.path(),
            "source": i.source(),
            "noteId": i.note_id(),
            "todoId": i.todo_id(),
            "countdownId": i.countdown_id(),
        })).collect::<Vec<_>>(),
        "size": p.size,
        "hideEntryCards": p.hide_entry_cards,
        "autoMountImages": p.auto_mount_images,
        "lang": p.lang,
        "notes": p.notes.iter().map(|n| serde_json::json!({
            "id": n.id,
            "text": n.text,
            "updatedAt": n.updated_at,
            "createdAt": n.created_at,
            "pinned": n.pinned,
        })).collect::<Vec<_>>(),
        "todos": p.todos.iter().map(|t| serde_json::json!({
            "id": t.id,
            "title": t.title,
            "text": t.text,
            "startAt": t.start_at,
            "endAt": t.end_at,
            "repeat": t.repeat,
            "remindStart": t.remind_start,
            "remindEnd": t.remind_end,
            "done": t.done,
            "updatedAt": t.updated_at,
            "createdAt": t.created_at,
            "pinned": t.pinned,
        })).collect::<Vec<_>>(),
        "countdowns": p.countdowns.iter().map(|c| serde_json::json!({
            "id": c.id,
            "title": c.title,
            "text": c.text,
            "endAt": c.end_at,
            "updatedAt": c.updated_at,
            "createdAt": c.created_at,
            "pinned": c.pinned,
        })).collect::<Vec<_>>(),
    })
}

#[tauri::command]
fn save_state(
    app: AppHandle,
    items: Vec<PersistedItem>,
    notes: Vec<PersistedNote>,
    todos: Vec<PersistedTodo>,
    countdowns: Vec<PersistedCountdown>,
    hide_entry_cards: bool,
) {
    let size = app.state::<AppState>().size.lock().unwrap().as_str().to_string();
    // 语言由托盘菜单维护（AppState 内存事实源），前端 save_state 不覆盖
    let lang = app.state::<AppState>().lang.lock().unwrap().clone();
    // 自动挂载图片开关由托盘菜单维护（读磁盘保留，前端 save_state 不覆盖）
    // 触发区域由选择器窗口维护，同样读磁盘保留
    let disk = read_state(&app);
    let auto_mount_images = disk.auto_mount_images;
    let trigger_range = disk.trigger_range;
    write_state(
        &app,
        &Persisted {
            items,
            size: Some(size),
            hide_entry_cards,
            auto_mount_images,
            trigger_range,
            lang,
            notes,
            todos,
            countdowns,
        },
    );
}

/// 待办提醒：只把窗口显示出来。前端 React 的 revealed 仍为 false
/// （绳子保持收起，仅展示消息本身），但 Rust 侧必须置 revealed=true——
/// Windows 钩子的命中区捕获受 revealed 门控，否则提醒消息收不到点击。
/// 关闭提醒时前端调 hide_rope 复位。
#[tauri::command]
fn show_reminder_window(app: AppHandle) {
    mousehook::set_revealed(true);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_always_on_top(true);
    }
}

// ---------- 触发区域选择器 ----------

const PICKER_LABEL: &str = "trigger-picker";
/// 选择器窗口高度（逻辑像素）：顶部框选条 + 下方按钮
const PICKER_HEIGHT: f64 = 150.0;

/// 打开「选择触发区域」窗口：铺满主显示器顶部，置顶、可交互。
/// 打开期间暂停顶部触发（mousehook::set_picking），关闭时恢复
fn open_trigger_picker(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(PICKER_LABEL) {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    mousehook::set_picking(true);
    let builder = tauri::WebviewWindowBuilder::new(app, PICKER_LABEL, tauri::WebviewUrl::default())
        .title("Trigger Area")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .focused(true);
    match builder.build() {
        Ok(win) => {
            if let Ok(Some(mon)) = win.primary_monitor() {
                let PhysicalSize { width, .. } = *mon.size();
                let pos = mon.position();
                let scale = mon.scale_factor();
                let _ = win.set_size(PhysicalSize::new(width, (PICKER_HEIGHT * scale).round() as u32));
                let _ = win.set_position(PhysicalPosition::new(pos.x, pos.y));
            }
            win.on_window_event(|e| {
                if let tauri::WindowEvent::Destroyed = e {
                    mousehook::set_picking(false);
                }
            });
            let _ = win.show();
            let _ = win.set_focus();
        }
        Err(e) => {
            eprintln!("trigger picker: {e}");
            mousehook::set_picking(false);
        }
    }
}

/// 选择器读取当前触发区域（比例区间）
#[tauri::command]
fn get_trigger_range() -> (f64, f64) {
    mousehook::trigger_range()
}

/// 选择器确认：生效 + 持久化 + 关闭选择器
#[tauri::command]
fn set_trigger_range(app: AppHandle, start: f64, end: f64) {
    let (a, b) = mousehook::normalize_range(start, end);
    mousehook::set_trigger_range(a, b);
    let mut p = read_state(&app);
    p.trigger_range = if a <= 0.0 && b >= 1.0 { None } else { Some((a, b)) };
    write_state(&app, &p);
    close_trigger_picker(app);
}

/// 关闭选择器（取消 / 确认后）
#[tauri::command]
fn close_trigger_picker(app: AppHandle) {
    if let Some(w) = app.get_webview_window(PICKER_LABEL) {
        let _ = w.destroy();
    }
    mousehook::set_picking(false);
}

/// 默认程序打开。
#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    open_with_shell(&path)
}

// ---------- 正文内联图片查看窗口 ----------
const VIEWER_LABEL: &str = "image-viewer";
/// 查看窗口底部留白与四周留白（逻辑像素；标注工具栏悬浮在图片上，不另占高度）
const VIEWER_BAR: f64 = 12.0;
const VIEWER_PAD: f64 = 12.0;

/// 查看窗口当前展示的图片：data URL + 打开方给的 token（编辑完成后据此回填到正文里的那张图）
#[derive(serde::Serialize, Clone)]
struct ViewerImage {
    src: String,
    token: String,
}
static VIEWER_IMAGE: Mutex<Option<ViewerImage>> = Mutex::new(None);

/// 打开（或复用）独立的大窗口查看 / 标注正文内联图片。
/// w / h 为图片原始像素尺寸（逻辑像素口径），窗口按其大小适配，最大占屏幕 85%。
/// 必须是 async：Windows 上同步命令里创建窗口会死锁（wry#583），表现为点了没反应。
#[tauri::command]
async fn open_image_viewer(
    app: AppHandle,
    data_url: String,
    w: f64,
    h: f64,
    title: String,
    token: String,
) -> Result<(), String> {
    let img = ViewerImage { src: data_url, token };
    *VIEWER_IMAGE.lock().unwrap() = Some(img.clone());
    if let Some(win) = app.get_webview_window(VIEWER_LABEL) {
        let _ = win.emit("viewer-image", img);
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }
    // 以主窗口所在显示器为准（多屏时在当前屏弹出）
    let mon = app
        .get_webview_window("main")
        .and_then(|m| m.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let (iw, ih) = (w.max(1.0), h.max(1.0));
    let (min_w, min_h) = (600.0, 360.0);
    let builder = tauri::WebviewWindowBuilder::new(&app, VIEWER_LABEL, tauri::WebviewUrl::default())
        .title(title)
        .always_on_top(true) // 编辑期间主窗口是置顶的全屏透明层，不置顶会被压在底下
        .resizable(true)
        .maximizable(true)
        .min_inner_size(min_w, min_h)
        .visible(false)
        .focused(true);
    let builder = if let Some(mon) = &mon {
        let scale = mon.scale_factor();
        let mw = mon.size().width as f64 / scale;
        let mh = mon.size().height as f64 / scale;
        // 窗口默认偏大：宽高都在屏幕的 60% ~ 85% 之间。
        // 图片在前端按宽度适配（最宽 = 窗口宽度，小图不放大），超出高度可滚动，
        // 这里按「宽度适配后的高度」定窗口高度
        let ww = (iw + VIEWER_PAD * 2.0).clamp((mw * 0.6).max(min_w), (mw * 0.85).max(min_w));
        let k = ((ww - VIEWER_PAD * 2.0) / iw).min(1.0);
        let wh = (ih * k + VIEWER_PAD + VIEWER_BAR).clamp((mh * 0.6).max(min_h), (mh * 0.85).max(min_h));
        let x = mon.position().x as f64 / scale + (mw - ww) / 2.0;
        let y = mon.position().y as f64 / scale + (mh - wh) / 2.0;
        builder.inner_size(ww, wh).position(x, y)
    } else {
        builder
            .inner_size((iw + VIEWER_PAD * 2.0).clamp(1000.0, 1400.0), (ih + VIEWER_PAD + VIEWER_BAR).clamp(700.0, 900.0))
            .center()
    };
    let win = builder.build().map_err(|e| format!("打开查看窗口失败：{e}"))?;
    win.on_window_event(|e| {
        if let tauri::WindowEvent::Destroyed = e {
            *VIEWER_IMAGE.lock().unwrap() = None;
        }
    });
    Ok(())
}

/// 图片卡片「编辑」：读原图为 data URL（全分辨率，交给查看 / 标注窗口）
#[tauri::command]
fn read_image_data_url(path: String) -> Result<String, String> {
    use base64::Engine as _;
    let bytes = fs::read(&path).map_err(|e| format!("读取图片失败：{e}"))?;
    let ext = PathBuf::from(&path)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        _ => "image/png",
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

/// 图片卡片「编辑」完成：把标注合成后的 data URL 落到 inbox（不覆盖原文件），返回新路径
#[tauri::command]
fn save_edited_image(app: AppHandle, data_url: String, name: String) -> Result<String, String> {
    use base64::Engine as _;
    let (head, b64) = data_url.split_once(',').ok_or("图片数据无效")?;
    let ext = if head.contains("image/jpeg") {
        "jpg"
    } else if head.contains("image/webp") {
        "webp"
    } else {
        "png"
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("图片数据无效：{e}"))?;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("inbox");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem = PathBuf::from(&name)
        .file_stem()
        .map(|s| sanitize_file_name(&s.to_string_lossy()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "图片".into());
    let stamp = chrono::Local::now().format("%H.%M.%S");
    let path = unique_path(&dir, &format!("{stem} 编辑 {stamp}.{ext}"));
    fs::write(&path, bytes).map_err(|e| format!("保存失败：{e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// 查看 / 编辑窗口「下载」：把 data URL 解码写到用户选择的路径
#[tauri::command]
fn write_data_url(path: String, data_url: String) -> Result<(), String> {
    use base64::Engine as _;
    let (_, b64) = data_url.split_once(',').ok_or("图片数据无效")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("图片数据无效：{e}"))?;
    fs::write(&path, bytes).map_err(|e| format!("保存失败：{e}"))
}

/// 单张另存为：复制文件到用户选择的路径
#[tauri::command]
fn copy_file(src: String, dst: String) -> Result<(), String> {
    fs::copy(&src, &dst).map(|_| ()).map_err(|e| format!("另存失败：{e}"))
}

/// 查看窗口载入后取当前图片
#[tauri::command]
fn viewer_image() -> Option<ViewerImage> {
    VIEWER_IMAGE.lock().unwrap().clone()
}

/// 在文件管理器中定位文件。文件夹则直接打开。
#[tauri::command]
fn show_in_folder(path: String) -> Result<(), String> {
    show_in_folder_impl(&path)
}

#[cfg(windows)]
fn show_in_folder_impl(path: &str) -> Result<(), String> {
    let p = PathBuf::from(path);
    if p.is_dir() {
        return open_with_shell(path);
    }
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOW;
    let verb: Vec<u16> = "open\0".encode_utf16().collect();
    let arg = format!(r#"/select,"{}"\0"#, path);
    let wide: Vec<u16> = "explorer\0".encode_utf16().collect();
    let args: Vec<u16> = arg.encode_utf16().collect();
    unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(wide.as_ptr()),
            PCWSTR(args.as_ptr()),
            None,
            SW_SHOW,
        );
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn show_in_folder_impl(path: &str) -> Result<(), String> {
    std::process::Command::new("open")
        .args(["-R", path])
        .status()
        .map(|_| ())
        .map_err(|e| format!("无法定位 {}: {}", path, e))
}

#[cfg(windows)]
fn open_with_shell(path: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOW;
    let wide: Vec<u16> = format!("{}\0", path).encode_utf16().collect();
    let verb: Vec<u16> = "open\0".encode_utf16().collect();
    let r = unsafe {
        ShellExecuteW(None, PCWSTR(verb.as_ptr()), PCWSTR(wide.as_ptr()), None, None, SW_SHOW)
    };
    if r.0 as usize > 32 {
        Ok(())
    } else {
        Err(format!("无法打开 {}", path))
    }
}

#[cfg(target_os = "macos")]
fn open_with_shell(path: &str) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(path)
        .status()
        .map(|_| ())
        .map_err(|e| format!("无法打开 {}: {}", path, e))
}

/// 全部另存为：在用户选择的文件夹内新建「晾衣绳 + 年月日时分秒」子文件夹，
/// 把绳子上的全部文件复制进去（重名自动加序号），完成后打开该子文件夹。
#[tauri::command]
fn save_to_folder(
    paths: Vec<String>,
    folder: String,
    notes: Vec<NoteFile>,
) -> Result<String, String> {
    let base = PathBuf::from(&folder);
    if !base.is_dir() {
        return Err(format!("目标文件夹不存在：{folder}"));
    }
    // 子文件夹名：晾衣绳 + 年月日时分秒（本地时间）
    let stamp = chrono::Local::now().format("晾衣绳%Y%m%d%H%M%S");
    let dst_dir = base.join(format!("{stamp}"));
    fs::create_dir_all(&dst_dir).map_err(|e| format!("创建文件夹失败：{e}"))?;
    for n in &notes {
        let file = unique_path(&dst_dir, &format!("{}.txt", sanitize_file_name(&n.name)));
        fs::write(&file, n.text.as_bytes()).map_err(|e| format!("写入便笺失败：{e}"))?;
    }
    for p in &paths {
        let src = PathBuf::from(p);
        if !src.exists() {
            continue;
        }
        let name = src.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        let mut dst = dst_dir.join(&name);
        let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        let ext = src.extension().map(|s| format!(".{}", s.to_string_lossy()));
        let mut i = 2;
        while dst.exists() {
            let nn = match &ext {
                Some(e) => format!("{} ({}){}", stem, i, e),
                None => format!("{} ({})", stem, i),
            };
            dst = dst_dir.join(nn);
            i += 1;
        }
        if src.is_dir() {
            copy_dir_recursive(&src, &dst).map_err(|e| e.to_string())?;
        } else {
            let _ = fs::copy(&src, &dst);
        }
    }
    // 打开新建的子文件夹让用户看到成果
    let dst = dst_dir.to_string_lossy().to_string();
    let _ = open_with_shell(&dst);
    Ok(dst)
}

/// 去掉文件名里的非法字符（Windows / macOS 通用），空名回退为「便笺」。
fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') && !c.is_control())
        .collect();
    let cleaned = cleaned.trim().to_string();
    if cleaned.is_empty() {
        "便笺".to_string()
    } else {
        cleaned
    }
}

/// 同目录下重名自动加序号（xxx (2).txt）。
fn unique_path(dir: &PathBuf, file_name: &str) -> PathBuf {
    let mut dst = dir.join(file_name);
    if !dst.exists() {
        return dst;
    }
    let stem = PathBuf::from(file_name)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let ext = PathBuf::from(file_name)
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()));
    let mut i = 2;
    while dst.exists() {
        let nn = match &ext {
            Some(e) => format!("{} ({}){}", stem, i, e),
            None => format!("{} ({})", stem, i),
        };
        dst = dir.join(nn);
        i += 1;
    }
    dst
}

fn copy_dir_recursive(src: &PathBuf, dst: &PathBuf) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let to = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &to)?;
        } else {
            fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

/// 单击复制：图片写 PNG + DIB + 文件列表；非图片写文件列表。
#[tauri::command]
fn copy_to_clipboard(path: String) -> Result<(), String> {
    clipboard::copy_file_to_clipboard(&path)
}

/// 便笺单击复制：写入纯文本（拖进输入框即可粘贴）。
#[tauri::command]
fn copy_text_to_clipboard(text: String) -> Result<(), String> {
    clipboard::copy_text_to_clipboard(&text)
}

/// 把便笺正文作为文本拖出（Windows 自己走 OLE；macOS 由前端插件负责）。
#[tauri::command]
fn drag_text(app: AppHandle, text: String) -> Result<(), String> {
    textdrag::start_text_drag(&app, &text)
}

/// 前端上报卡片命中区域（物理像素，屏幕坐标系），驱动点击穿透。
/// 首次 set_hit_rects 时补注册 OLE 拖放（只跑一次，后续由 show_rope / 预热重装）。
static DROP_INSTALLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn set_hit_rects(
    app: AppHandle,
    rects: Vec<(f64, f64, f64, f64)>,
    panel_h: f64,
    scrollable: bool,
) {
    mousehook::set_regions(&app, rects, panel_h, scrollable);
    // 前端就绪后补注册 OLE 拖放（wry 只注册了初始子窗口，深层子窗口漏注册）。
    // RegisterDragDrop 要求主线程（OLE STA）
    if !DROP_INSTALLED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || filedrop::install(&app2));
    }
}

#[tauri::command]
fn set_capture_override(on: bool) {
    mousehook::set_override(on);
}

/// 显示绳子窗口（截图 / 顶部拖拽触发）。
#[tauri::command]
fn show_rope(app: AppHandle) {
    reveal_rope(&app);
}

/// 唤出绳子：置 revealed + 显示窗口 + 置顶 + 延迟重装拖放注册。
/// show_rope 命令与多开检测回调（第二实例启动）共用。
fn reveal_rope(app: &AppHandle) {
    mousehook::set_revealed(true);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_always_on_top(true);
        // 窗口从隐藏恢复显示时 WebView2 会异步销毁/重建深层子窗口（drop 目标所在）。
        // 立即重装太早（子窗口还没建好），延迟 350ms 到主线程幂等重装：
        // REGISTERED 命中的窗口用 OLE 属性验证注册存活，HWND 复用也能正确重注册
        let app2 = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(350));
            let app3 = app2.clone();
            let _ = app2.run_on_main_thread(move || filedrop::install(&app3));
        });
    }
}

/// 真正把条带窗口从屏幕上撤掉（Windows 兜底）。
///
/// tao 的 `set_visible` 走 `WindowState::apply_diff`：算出的窗口标志与缓存一致时
/// 直接 return（见 tao-0.37 `platform_impl/windows/window_state.rs` 的 `apply_diff`
/// 开头 `if diff.is_empty() { return }`）。而启动预热为了让 WebView2 先渲染一次，
/// 用裸 `ShowWindow(SW_SHOWNOACTIVATE)` 显示了窗口，绕过了 tao 的缓存 ——
/// 缓存里 VISIBLE 仍是 false，于是随后的 `win.hide()` 是**空操作**：
/// 收起后条带窗口（全宽、置顶、~200px 高）一直留在屏幕顶上，只能靠
/// WS_EX_TRANSPARENT 假装不存在。一旦命中区/强制交互状态出现任何残留，
/// 这块"看不见"的条带就会吞掉下方窗口的点击与拖动。
///
/// 这里先调 tao 的 `hide()`（把缓存标志同步成 false），再补一次裸 SW_HIDE，
/// 保证无论缓存状态如何，窗口都真的从屏幕上消失且状态自洽（不会影响下次 show）。
#[cfg(windows)]
pub(crate) fn force_hide(win: &tauri::WebviewWindow) {
    let _ = win.hide();
    if let Ok(h) = win.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
        unsafe {
            let _ = ShowWindow(HWND(h.0 as *mut _), SW_HIDE);
        }
    }
}

#[cfg(not(windows))]
pub(crate) fn force_hide(win: &tauri::WebviewWindow) {
    let _ = win.hide();
}

/// 隐藏绳子窗口（滑出动画结束后调用）。
#[tauri::command]
fn hide_rope(app: AppHandle) {
    mousehook::set_revealed(false);
    // 重置顶部触发状态：隐藏后鼠标再放顶部/再拖拽都能重新唤出
    mousehook::reset_triggers();
    // 恢复条带窗口尺寸（右键菜单打开时可能临时加高过）
    place_window(&app);
    if let Some(win) = app.get_webview_window("main") {
        force_hide(&win);
    }
}

/// 收起动画开始（不是结束）就立刻转回完全穿透。
///
/// 收起动画有 1.33s，这期间条带窗口仍在屏幕上：若等动画结束才 `hide_rope`，
/// 这段时间内的拖拽（尤其"拖入文件"分支会把整条条带变成可命中）会拦住
/// 下方窗口的点击与拖动。这里提前把 revealed 置 false 并复位触发状态，
/// 让整条条带在整个滑出过程里都是穿透的。
#[tauri::command]
fn collapse_rope(app: AppHandle) {
    let _ = app;
    mousehook::set_revealed(false);
    mousehook::reset_triggers();
}

/// 待办提醒展示期间绳子收起：不隐藏窗口、不缩回条带高度（提醒消息
/// 要继续显示且窗口已临时全屏化），但与 hide_rope 同样复位顶部触发
/// 状态，并保持 revealed=true（Windows 命中区捕获的门控，消息必须可点）。
#[tauri::command]
fn collapse_rope_keep_window(app: AppHandle) {
    let _ = app;
    mousehook::set_revealed(true);
    mousehook::reset_triggers();
}

#[tauri::command]
fn make_thumb(app: AppHandle, path: String, max_px: u32) -> serde_json::Value {
    match thumbs::make_thumb(&app, &path, max_px) {
        Ok(t) => serde_json::json!({
            "kind": t.kind,
            "w": t.w,
            "h": t.h,
            "b64": t.b64,
            "icon": t.icon_path,
        }),
        Err(e) => serde_json::json!({ "error": e }),
    }
}

#[tauri::command]
fn window_resized(app: AppHandle) {
    place_window(&app);
}

/// 把应用激活到前台。
/// macOS：crabnebula 的 start_drag 在应用未激活时拉不起原生拖拽会话
/// （首拖/切到别的 App 再拖会失败），这里在拖拽手势开始时主动激活；
/// Windows 用 SetForegroundWindow 置前，其余平台空实现。
#[cfg(target_os = "macos")]
#[tauri::command]
fn activate_app(_app: AppHandle) {
    use objc::class;
    use objc::msg_send;
    use objc::runtime::Object;
    use objc::sel;
    use objc::sel_impl;
    unsafe {
        let app_inst: *mut Object = msg_send![class!(NSApplication), sharedApplication];
        let _: () = msg_send![app_inst, activateIgnoringOtherApps: objc::runtime::YES];
    }
}

#[cfg(windows)]
#[tauri::command]
fn activate_app(app: AppHandle) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{SetForegroundWindow, ShowWindow, SW_RESTORE};
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(h) = win.hwnd() {
            let hwnd = HWND(h.0 as *mut _);
            unsafe {
                let _ = ShowWindow(hwnd, SW_RESTORE);
                let _ = SetForegroundWindow(hwnd);
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
fn activate_app(_app: AppHandle) {}

/// 请求 macOS「辅助功能 / 输入监控」授权以启用精细点击穿透（未授权时自动回退粗粒度方案）。
#[tauri::command]
fn request_mac_permission(app: AppHandle) -> bool {
    mousehook::mac_request_permission(&app)
}

// ---------- 运行 ----------

pub fn run() {
    tauri::Builder::default()
        // 多开检测：必须最先注册。第二个实例启动时把启动事件转发到这里后自行退出。
        // 行为：唤出绳子 + 弹原生对话框提示应用已在运行
        .plugin(
            tauri_plugin_single_instance::init(|app, _args, _cwd| {
                // 唤出已运行实例的绳子（与 show_rope 同路径，含拖放重装）
                reveal_rope(app);
                let _ = app.emit("already-running", ());
                // 弹窗提示（按当前界面语言取文案）
                let lang = app
                    .state::<AppState>()
                    .lang
                    .lock()
                    .unwrap()
                    .clone()
                    .unwrap_or_else(|| "en".into());
                let (title, body) = if lang == "zh" {
                    ("晾衣绳", "文件晾衣绳已在运行中，无需重复启动。鼠标移入屏幕顶部悬停2秒，可进行查看。")
                } else {
                    ("Clothesline", "Clothesline is already running. No need to start it again.")
                };
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                app.dialog()
                    .message(body)
                    .title(title)
                    .kind(MessageDialogKind::Info)
                    .show(|_| {});
            }),
        )
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(AppState {
            size: Mutex::new(SizeKey::Small),
            hide_entry_cards: Mutex::new(false),
            lang: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            save_state,
            open_path,
            open_image_viewer,
            viewer_image,
            read_image_data_url,
            save_edited_image,
            copy_file,
            write_data_url,
            show_in_folder,
            save_to_folder,
            copy_to_clipboard,
            copy_text_to_clipboard,
            drag_text,
            set_hit_rects,
            set_capture_override,
            make_thumb,
            window_resized,
            show_rope,
            hide_rope,
            collapse_rope,
            collapse_rope_keep_window,
            show_reminder_window,
            activate_app,
            request_mac_permission,
            get_trigger_range,
            set_trigger_range,
            close_trigger_picker,
            screenshot::start_screenshot,
            screenshot::screenshot_image,
            screenshot::screenshot_confirm,
            screenshot::screenshot_save,
            screenshot::screenshot_cancel,
            screenshot::screenshot_show,
            screenshot::screenshot_reveal,
            screenshot::screenshot_log
        ])
        .setup(|app| {
            // macOS 显示窗口时会把贴顶的窗口挤到菜单栏下方：跟踪主窗口实际位置，
            // 供鼠标钩子把屏幕坐标换算成窗口内坐标（见 mousehook::set_window_offset）
            #[cfg(target_os = "macos")]
            if let Some(win) = app.get_webview_window("main") {
                let w2 = win.clone();
                win.on_window_event(move |e| {
                    if let tauri::WindowEvent::Moved(p) = e {
                        let scale = w2.scale_factor().unwrap_or(1.0);
                        mousehook::set_window_offset(p.x as f64 / scale, p.y as f64 / scale);
                    }
                });
            }
            // 恢复卡片大小
            let st = read_state(app.handle());
            if let Some(s) = &st.size {
                *app.state::<AppState>().size.lock().unwrap() = SizeKey::from_str(s);
            }
            // 恢复「隐藏入口卡片」开关（托盘菜单勾选态）
            *app.state::<AppState>().hide_entry_cards.lock().unwrap() = st.hide_entry_cards;
            // 恢复「自动挂载图片」开关（剪贴板监听，默认关闭）
            clipboard::set_watch_enabled(st.auto_mount_images);
            // 恢复触发区域（缺省全宽）
            if let Some((a, b)) = st.trigger_range {
                mousehook::set_trigger_range(a, b);
            }
            // 恢复语言偏好；未持久化过则按系统地区推断（zh-* → zh，其它 → en）。
            // sys-locale 跨平台取首选语言，失败按英文
            let detected = sys_locale::get_locale()
                .map(|l| if l.to_lowercase().starts_with("zh") { "zh" } else { "en" })
                .unwrap_or("en");
            let lang = st.lang.filter(|l| l == "zh" || l == "en").unwrap_or_else(|| detected.to_string());
            *app.state::<AppState>().lang.lock().unwrap() = Some(lang);
            place_window(app.handle());
            // 初始完全穿透，等待前端上报命中区
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_ignore_cursor_events(true);
                // 预热：不激活地显示一次（窗口全透明 + 穿透 + 内容移出视口，用户无感），
                // 让 WebView2 完成首次渲染——深层子窗口（拖放目标）此刻才创建。
                // 1.5s 后隐藏；期间若已唤出（REVEALED）则不隐藏。
                // drop target 无需此刻安装：hide 时子窗口销毁注册随之作废，
                // 唤出时 show_rope 会延迟重装（幂等 + 存活性验证）
                #[cfg(windows)]
                if let Ok(h) = win.hwnd() {
                    use windows::Win32::Foundation::HWND;
                    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
                    unsafe { let _ = ShowWindow(HWND(h.0 as *mut _), SW_SHOWNOACTIVATE); };
                }
                let app2 = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    let app3 = app2.clone();
                    let _ = app2.run_on_main_thread(move || {
                        if !mousehook::is_revealed() {
                            if let Some(w) = app3.get_webview_window("main") {
                                // 预热用的是裸 ShowWindow，tao 缓存的 VISIBLE 仍是 false，
                                // 这里必须走 force_hide 才能真正撤掉窗口（否则它会一直
                                // 置顶留在屏幕顶部那片区域里）
                                force_hide(&w);
                            }
                        }
                    });
                });
            }
            build_tray(app.handle())?;
            clipboard::start_watcher(app.handle().clone());
            mousehook::start(app.handle().clone());
            // 预热截图窗口：常驻隐藏，点相机卡片时省掉 WebView 创建 + 页面载入
            screenshot::prewarm(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 托盘菜单文案（按语言取）。zh 覆盖中国大陆与台湾、港澳及南海诸岛
/// （同为中文地区），其余地区默认英文
struct TrayText {
    note_new: &'static str,
    note_open: &'static str,
    hide_entry: &'static str,
    auto_mount: &'static str,
    trigger_area: &'static str,
    language: &'static str,
    lang_zh: &'static str,
    lang_en: &'static str,
    help: &'static str,
    size: &'static str,
    size_small: &'static str,
    size_medium: &'static str,
    size_large: &'static str,
    autostart: &'static str,
    quit: &'static str,
    tooltip: &'static str,
}

const TRAY_ZH: TrayText = TrayText {
    note_new: "新增便笺",
    note_open: "打开笔记本",
    hide_entry: "隐藏入口卡片",
    auto_mount: "自动挂载图片",
    trigger_area: "选择触发区域",
    language: "语言",
    lang_zh: "中文",
    lang_en: "English",
    help: "使用说明",
    size: "卡片大小",
    size_small: "小（默认）",
    size_medium: "中",
    size_large: "大",
    autostart: "开机启动",
    quit: "退出",
    tooltip: "晾衣绳：双击显示/收起，右键菜单",
};

const TRAY_EN: TrayText = TrayText {
    note_new: "New Note",
    note_open: "Open Notebook",
    hide_entry: "Hide entry card",
    auto_mount: "Auto mount images",
    trigger_area: "Select trigger area",
    language: "Language",
    lang_zh: "中文",
    lang_en: "English",
    help: "Help",
    size: "Card Size",
    size_small: "Small (default)",
    size_medium: "Medium",
    size_large: "Large",
    autostart: "Launch at Login",
    quit: "Quit",
    tooltip: "Clothesline: double-click to show/hide, right-click for menu",
};

fn tray_text(lang: &str) -> &'static TrayText {
    if lang == "zh" {
        &TRAY_ZH
    } else {
        &TRAY_EN
    }
}

/// 需要在语言切换时更新文本的托盘菜单项 handle 集合
struct TrayItems {
    note_new: MenuItem<Wry>,
    note_open: MenuItem<Wry>,
    hide_entry: CheckMenuItem<Wry>,
    auto_mount: CheckMenuItem<Wry>,
    trigger_area: MenuItem<Wry>,
    help: MenuItem<Wry>,
    lang_menu: Submenu<Wry>,
    lang_zh: CheckMenuItem<Wry>,
    lang_en: CheckMenuItem<Wry>,
    size_menu: Submenu<Wry>,
    small: CheckMenuItem<Wry>,
    medium: CheckMenuItem<Wry>,
    large: CheckMenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
    quit: MenuItem<Wry>,
}

/// 语言切换：更新全部菜单项文本（含「语言」子菜单标题）+ 语言单选勾选
/// + 托盘 tooltip，并通知前端同步 i18n
fn apply_tray_lang(app: &AppHandle, items: &TrayItems, lang: &str) {
    let txt = tray_text(lang);
    let _ = items.note_new.set_text(txt.note_new);
    let _ = items.note_open.set_text(txt.note_open);
    let _ = items.hide_entry.set_text(txt.hide_entry);
    let _ = items.auto_mount.set_text(txt.auto_mount);
    let _ = items.trigger_area.set_text(txt.trigger_area);
    let _ = items.help.set_text(txt.help);
    let _ = items.lang_menu.set_text(txt.language);
    let _ = items.lang_zh.set_text(txt.lang_zh);
    let _ = items.lang_en.set_text(txt.lang_en);
    let _ = items.size_menu.set_text(txt.size);
    let _ = items.small.set_text(txt.size_small);
    let _ = items.medium.set_text(txt.size_medium);
    let _ = items.large.set_text(txt.size_large);
    let _ = items.autostart.set_text(txt.autostart);
    let _ = items.quit.set_text(txt.quit);
    let _ = items.lang_zh.set_checked(lang == "zh");
    let _ = items.lang_en.set_checked(lang == "en");
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(txt.tooltip));
    }
    let _ = app.emit("lang-changed", lang);
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let app_state = app.state::<AppState>();
    let cur_size = app_state.size.lock().unwrap();
    let auto_on = app
        .state::<tauri_plugin_autostart::AutoLaunchManager>()
        .is_enabled()
        .unwrap_or(false);
    let lang = app_state
        .lang
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_else(|| "en".to_string());
    let txt = tray_text(&lang);

    // --- 菜单项 ---
    let autostart = CheckMenuItem::with_id(app, "autostart", txt.autostart, true, auto_on, None::<&str>)?;
    let small = CheckMenuItem::with_id(app, "size-small", txt.size_small, true, *cur_size == SizeKey::Small, None::<&str>)?;
    let medium = CheckMenuItem::with_id(app, "size-medium", txt.size_medium, true, *cur_size == SizeKey::Medium, None::<&str>)?;
    let large = CheckMenuItem::with_id(app, "size-large", txt.size_large, true, *cur_size == SizeKey::Large, None::<&str>)?;
    let help = MenuItem::with_id(app, "help", txt.help, true, None::<&str>)?;
    // 便笺功能入口：置顶（使用说明之上），绳子没唤出时由前端一并唤出
    let note_new = MenuItem::with_id(app, "note-new", txt.note_new, true, None::<&str>)?;
    let note_open = MenuItem::with_id(app, "note-open", txt.note_open, true, None::<&str>)?;
    // 隐藏入口卡片：勾选后收起晾衣绳上的特殊入口卡片（便笺管理入口）。
    // 勾选态取内存开关（setup 时已从持久化恢复），不读 is_checked()
    let hide_entry = CheckMenuItem::with_id(
        app,
        "hide-entry-cards",
        txt.hide_entry,
        true,
        *app_state.hide_entry_cards.lock().unwrap(),
        None::<&str>,
    )?;
    // 自动挂载图片：勾选 = 监听剪贴板（截图 / 复制图片自动挂绳）。
    // 勾选态取持久化值（setup 时已恢复到 clipboard 开关），默认关闭
    let auto_mount = CheckMenuItem::with_id(
        app,
        "auto-mount-images",
        txt.auto_mount,
        true,
        clipboard::watch_enabled(),
        None::<&str>,
    )?;
    // 选择触发区域：打开顶部框选窗口，限定唤出绳子的屏幕 X 区间
    let trigger_area = MenuItem::with_id(app, "trigger-area", txt.trigger_area, true, None::<&str>)?;
    // 语言二级子菜单（使用说明上方）：中文 / English 单选
    let lang_zh = CheckMenuItem::with_id(app, "lang-zh", txt.lang_zh, true, lang == "zh", None::<&str>)?;
    let lang_en = CheckMenuItem::with_id(app, "lang-en", txt.lang_en, true, lang == "en", None::<&str>)?;
    let sep = tauri::menu::PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", txt.quit, true, None::<&str>)?;

    let size_menu = Submenu::with_items(app, txt.size, true, &[&small, &medium, &large])?;
    let lang_menu = Submenu::with_items(app, txt.language, true, &[&lang_zh, &lang_en])?;
    let menu = Menu::with_items(
        app,
        &[
            &note_new, &note_open, &hide_entry, &auto_mount, &trigger_area, &sep,
            &lang_menu, &help, &sep,
            &size_menu, &autostart, &sep, &quit,
        ],
    )?;
    drop(cur_size);
    drop(app_state);

    // 单选互斥需要持有各菜单项 handle
    let (small_h, medium_h, large_h) = (small.clone(), medium.clone(), large.clone());
    let autostart_h = autostart.clone();
    let hide_entry_h = hide_entry.clone();
    let auto_mount_h = auto_mount.clone();
    // 语言菜单文本随语言切换重建，需持有全部可变文本菜单项 handle
    let tray_items_lang = TrayItems {
        note_new: note_new.clone(),
        note_open: note_open.clone(),
        hide_entry: hide_entry.clone(),
        auto_mount: auto_mount.clone(),
        trigger_area: trigger_area.clone(),
        help: help.clone(),
        lang_menu: lang_menu.clone(),
        lang_zh: lang_zh.clone(),
        lang_en: lang_en.clone(),
        size_menu: size_menu.clone(),
        small: small.clone(),
        medium: medium.clone(),
        large: large.clone(),
        autostart: autostart.clone(),
        quit: quit.clone(),
    };

    // 透明背景专用托盘图标（64px 优化版，嵌入二进制）
    let tray_icon =
        tauri::image::Image::from_bytes(include_bytes!("../icons/tray-64.png")).expect("tray icon");

    let tray = TrayIconBuilder::with_id("main")
        .icon(tray_icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| {
            let id = event.id().as_ref().to_string();
            match id.as_str() {
                "note-new" => {
                    // 新增便笺：前端建便笺、挂卡片并弹出编辑窗
                    let _ = app.emit("tray-new-note", ());
                }
                "note-open" => {
                    // 打开笔记本（便笺管理器）
                    let _ = app.emit("tray-open-notebook", ());
                }
                "hide-entry-cards" => {
                    // 隐藏入口卡片：翻转内存开关，显式落到目标勾选态
                    // （Windows 点击时系统已自动翻转过菜单勾选态，不能读 is_checked 取反），
                    // 再通知前端（前端负责即时收起/恢复入口卡片并持久化）
                    let on = {
                        let st = app.state::<AppState>();
                        let mut cur = st.hide_entry_cards.lock().unwrap();
                        *cur = !*cur;
                        *cur
                    };
                    let _ = hide_entry_h.set_checked(on);
                    let _ = app.emit("hide-entry-cards", on);
                }
                "auto-mount-images" => {
                    // 自动挂载图片：翻转剪贴板监听开关，显式落到目标勾选态
                    // （Windows 点击时系统已自动翻转过菜单勾选态，不能读 is_checked 取反），
                    // 并持久化。取消勾选后 watcher 不再读取剪贴板内容
                    let on = {
                        let mut p = read_state(app);
                        p.auto_mount_images = !p.auto_mount_images;
                        let on = p.auto_mount_images;
                        write_state(app, &p);
                        on
                    };
                    clipboard::set_watch_enabled(on);
                    let _ = auto_mount_h.set_checked(on);
                }
                "trigger-area" => {
                    open_trigger_picker(app);
                }
                "help" => {
                    // 弹出使用说明：由前端渲染与卡片同款的弹窗
                    let _ = app.emit("show-help", ());
                }
                "lang-zh" | "lang-en" => {
                    // 语言切换：更新内存事实源 → 重建菜单文本 → 持久化 → 通知前端
                    let lang = id.trim_start_matches("lang-").to_string();
                    {
                        let st = app.state::<AppState>();
                        *st.lang.lock().unwrap() = Some(lang.clone());
                        // 持久化（只带语言字段，保留其余状态）
                        let mut p = read_state(app);
                        p.lang = Some(lang.clone());
                        write_state(app, &p);
                    }
                    apply_tray_lang(app, &tray_items_lang, &lang);
                }
                "quit" => {
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.hide();
                    }
                    app.exit(0);
                }
                "autostart" => {
                    let m = app.state::<tauri_plugin_autostart::AutoLaunchManager>();
                    let on = m.is_enabled().unwrap_or(false);
                    let r = if on { m.disable() } else { m.enable() };
                    if let Err(e) = r {
                        eprintln!("autostart: {e}");
                    }
                    let _ = autostart_h.set_checked(!on);
                }
                "size-small" | "size-medium" | "size-large" => {
                    let key = SizeKey::from_str(&id[5..]);
                    *app.state::<AppState>().size.lock().unwrap() = key;
                    place_window(app);
                    // 单选：仅当前项勾选
                    let _ = small_h.set_checked(key == SizeKey::Small);
                    let _ = medium_h.set_checked(key == SizeKey::Medium);
                    let _ = large_h.set_checked(key == SizeKey::Large);
                    let _ = app.emit("size-changed", key.as_str());
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                let _ = tray.app_handle().emit("tray-toggle", ());
            }
        })
        .build(app)?;
    let _ = tray.set_tooltip(Some(tray_text(
        &app.state::<AppState>().lang.lock().unwrap().clone().unwrap_or_else(|| "en".into()),
    ).tooltip));
    Ok(())
}
