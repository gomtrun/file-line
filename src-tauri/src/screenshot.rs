//! 相机卡片：区域截图。
//!
//! 流程：点击绳上相机卡片 → `start_screenshot` 先撤掉条带窗口（不入镜），
//! 稍等合成器刷新后抓取光标所在显示器的整屏画面（冻结帧，存在内存），
//! 再把常驻（启动时预热、平时隐藏）的全屏置顶 `screenshot` 窗口铺到该显示器上展示冻结帧，
//! 用户拖拽框选 → `screenshot_confirm` 按原始像素裁剪、存 PNG 到 inbox，
//! 发 `clip-new` 让主窗口挂上绳（与剪贴板图片同一路径）。
//! Esc / 右键 / 取消 → `screenshot_cancel` 隐藏窗口（不销毁，下次复用）。

use std::io::Cursor;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use image::RgbaImage;
use tauri::{AppHandle, Emitter, Manager, PhysicalSize};

use crate::{clipboard, mousehook};

pub const SHOT_LABEL: &str = "screenshot";

/// 冻结帧：GDI 原始 BGRA 像素（确认导出 PNG 的无损源，alpha 字节无效）
/// + 预览用 JPEG（16MB 原始帧走 IPC 要 ~500ms，JPEG 只有几百 KB）
struct Frame {
    w: u32,
    h: u32,
    bgra: Vec<u8>,
    jpeg: Vec<u8>,
}

/// 当前冻结帧（打开截图窗口期间有效，关窗即清）
static FRAME: Mutex<Option<Frame>> = Mutex::new(None);

/// 本次截图会话的开始时间（None = 无会话）：用于识别「前端异常、始终没显示出来」的卡死会话
static STARTED: Mutex<Option<Instant>> = Mutex::new(None);

/// 会话超过此时长窗口仍未显示即视为卡死（正常载入远小于此值）
const STALE_MS: u64 = 4000;

/// 撤掉条带窗口后等待合成器刷新的时间。Windows 的 force_hide 本身同步、耗时
/// ~100ms，再留 50ms ≈ 3 帧余量足够；macOS 的 orderOut 由 WindowServer
/// 异步合成，保守留 100ms
#[cfg(windows)]
const HIDE_SETTLE_MS: u64 = 50;
#[cfg(not(windows))]
const HIDE_SETTLE_MS: u64 = 100;

/// 临时诊断日志（排查完删除）
pub fn dlog(msg: &str) {
    use std::io::Write;
    let path = std::env::temp_dir().join("file-line-shot.log");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{:?} {msg}", std::time::SystemTime::now());
    }
}

#[tauri::command]
pub fn screenshot_log(msg: String) {
    dlog(&format!("[fe] {msg}"));
}

/// 光标所在的 Tauri 显示器；找不到退回主显示器。
///
/// macOS 下 tao 的坐标体系不统一：光标「物理」坐标按**主屏**缩放换算，
/// 显示器位置却按**各自**缩放换算，混合 DPI 多屏时直接比较会命中错屏。
/// 因此统一换回逻辑点（CG 全局坐标）再比较
fn cursor_monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    let cur = app.cursor_position().ok()?;
    #[cfg(target_os = "macos")]
    let cur = {
        let k = app.primary_monitor().ok()??.scale_factor().max(0.1);
        tauri::PhysicalPosition::new(cur.x / k, cur.y / k)
    };
    let mons = app.available_monitors().ok()?;
    let hit = mons.into_iter().find(|m| {
        let (px, py, sw, sh) = (
            m.position().x as f64,
            m.position().y as f64,
            m.size().width as f64,
            m.size().height as f64,
        );
        #[cfg(target_os = "macos")]
        let (px, py, sw, sh) = {
            let k = m.scale_factor().max(0.1);
            (px / k, py / k, sw / k, sh / k)
        };
        cur.x >= px && cur.x < px + sw && cur.y >= py && cur.y < py + sh
    });
    match hit {
        Some(m) => Some(m),
        None => app.primary_monitor().ok()?,
    }
}

/// macOS 屏幕录制权限（10.15+）。未授权时 CGWindowListCreateImage 不报错，
/// 只返回桌面壁纸 + 菜单栏（看不到任何其它应用窗口），必须事先检查。
/// 符号按需 dlsym：直接链接会让 10.13/10.14 启动即因缺符号崩溃
#[cfg(target_os = "macos")]
mod mac_perm {
    use std::ffi::{c_char, c_void};
    use std::sync::atomic::{AtomicBool, Ordering};

    extern "C" {
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }
    const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;

    unsafe fn call(name: &[u8]) -> Option<bool> {
        let f = dlsym(RTLD_DEFAULT, name.as_ptr() as *const c_char);
        if f.is_null() {
            return None;
        }
        let f: extern "C" fn() -> bool = std::mem::transmute(f);
        Some(f())
    }

    /// 是否已授权（系统低于 10.15 无此权限概念，视为已授权）
    pub fn allowed() -> bool {
        unsafe { call(b"CGPreflightScreenCaptureAccess\0") }.unwrap_or(true)
    }

    /// 本进程是否已弹过系统授权框
    static REQUESTED: AtomicBool = AtomicBool::new(false);

    /// 请求授权：本次运行首次调用弹系统授权框（框内可直达系统设置）；
    /// 之后系统不会再弹，改为直接打开「隐私与安全性 → 屏幕录制」设置页
    pub fn request() {
        if !REQUESTED.swap(true, Ordering::SeqCst) {
            unsafe { call(b"CGRequestScreenCaptureAccess\0") };
        } else {
            let _ = std::process::Command::new("open")
                .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
                .spawn();
        }
    }
}

/// 抓取指定显示器整屏（Windows：GDI BitBlt；其他平台：xcap）
///
/// xcap 在 Windows 上每次抓屏都要重建 DXGI 复制会话，本机 2560×1600 实测
/// ~800ms（打开截图的最大头）；GDI BitBlt 拷贝整屏仅需几十毫秒。
#[cfg(windows)]
fn capture(mon: &tauri::Monitor) -> Result<Frame, String> {
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS, SRCCOPY,
    };

    let p = mon.position();
    let s = mon.size();
    let (w, h) = (s.width as i32, s.height as i32);
    if w <= 0 || h <= 0 {
        return Err("bad monitor size".into());
    }
    unsafe {
        // 整个虚拟屏幕的 DC：源坐标用显示器物理坐标
        let hdc_screen = GetDC(None);
        if hdc_screen.is_invalid() {
            return Err("GetDC failed".into());
        }
        let hdc_mem = CreateCompatibleDC(None);
        if hdc_mem.is_invalid() {
            ReleaseDC(None, hdc_screen);
            return Err("CreateCompatibleDC failed".into());
        }
        let hbmp = CreateCompatibleBitmap(hdc_screen, w, h);
        if hbmp.is_invalid() {
            let _ = DeleteDC(hdc_mem);
            ReleaseDC(None, hdc_screen);
            return Err("CreateCompatibleBitmap failed".into());
        }
        let old = SelectObject(hdc_mem, hbmp.into());
        // 不带 CAPTUREBLT：该标志要求捕获所有分层(透明)窗口，DWM 下每次
        // BitBlt 都要全屏合成配合，实测整屏 2560×1600 慢到 ~800ms；
        // 纯 SRCCOPY 只差极少数透明覆盖窗，速度差一个数量级以上
        let t_blt = std::time::Instant::now();
        let blt = BitBlt(hdc_mem, 0, 0, w, h, Some(hdc_screen), p.x, p.y, SRCCOPY);
        dlog(&format!("bitblt {}ms", t_blt.elapsed().as_millis()));
        // 不做零初始化(GetDIBits 会覆盖全图，失败时直接弃用)
        let len = (w * h * 4) as usize;
        let mut buf: Vec<u8> = Vec::with_capacity(len);
        buf.set_len(len);
        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // 负值 = 顶行在先
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let t_dib = std::time::Instant::now();
        let lines = GetDIBits(
            hdc_mem,
            hbmp,
            0,
            h as u32,
            Some(buf.as_mut_ptr().cast()),
            &mut bi,
            DIB_RGB_COLORS,
        );
        dlog(&format!("getdibits {}ms", t_dib.elapsed().as_millis()));
        // 清理（与获取顺序相反）
        let _ = SelectObject(hdc_mem, old);
        let _ = DeleteObject(hbmp.into());
        let _ = DeleteDC(hdc_mem);
        ReleaseDC(None, hdc_screen);
        if let Err(e) = blt {
            return Err(format!("BitBlt: {e}"));
        }
        if lines != h {
            return Err(format!("GetDIBits lines={lines}"));
        }
        // 保留 GDI 原始 BGRA 排列（与 BMP 32bpp 一致）：前端直接组装 BMP 头展示，
        // 不在这里转 RGBA —— 逐像素转换在 debug 构建下要 ~120ms，且 alpha 字节
        // 本来无效，等确认导出 PNG 时再按需转换裁剪区域（小得多）
        Ok(Frame { w: w as u32, h: h as u32, bgra: buf, jpeg: Vec::new() })
    }
}

/// 预览用 JPEG（质量 85，4:2:0）：16MB 原始帧走 IPC 要 ~500ms，几百 KB 的 JPEG
/// 只需 ~15ms。仅用于展示；确认导出 PNG 走无损 BGRA 原帧。
/// 用 jpeg-encoder（AVX2 SIMD，直接吃 BGRA 排列）：image crate 自带编码器
/// 加上 BGRA→RGB 逐像素转换，2560×1600 实测 debug 下 ~1.6s，是打开截图的最大头
fn encode_preview_jpeg(fr: &Frame) -> Result<Vec<u8>, String> {
    let (w, h) = (
        u16::try_from(fr.w).map_err(|_| "frame too wide")?,
        u16::try_from(fr.h).map_err(|_| "frame too tall")?,
    );
    let mut j = Vec::with_capacity(fr.bgra.len() / 16);
    let enc = jpeg_encoder::Encoder::new(&mut j, 85);
    enc.encode(&fr.bgra, w, h, jpeg_encoder::ColorType::Bgra)
        .map_err(|e| e.to_string())?;
    Ok(j)
}

/// 抓取指定显示器整屏（macOS：xcap 按点找显示器）
#[cfg(not(windows))]
fn capture(mon: &tauri::Monitor) -> Result<Frame, String> {
    let p = mon.position();
    let s = mon.size();
    // 取显示器中心点，避开相邻显示器边界的歧义
    let cx = p.x as f64 + s.width as f64 / 2.0;
    let cy = p.y as f64 + s.height as f64 / 2.0;
    #[cfg(target_os = "macos")]
    let (cx, cy) = {
        let k = mon.scale_factor().max(0.1);
        (cx / k, cy / k)
    };
    let m = xcap::Monitor::from_point(cx.round() as i32, cy.round() as i32).map_err(|e| e.to_string())?;
    let img = m.capture_image().map_err(|e| e.to_string())?;
    let (w, h) = (img.width(), img.height());
    let mut bgra = img.into_raw();
    // 统一转成 BGRA 排列存帧（与 BMP 32bpp 一致）
    for px in bgra.chunks_exact_mut(4) {
        px.swap(0, 2);
    }
    Ok(Frame { w, h, bgra, jpeg: Vec::new() })
}

/// 结束本次截图并清理状态（取消 / 确认共用）。
/// 窗口只隐藏不销毁：常驻复用，下次打开省掉 WebView 创建 + 页面载入（实测 ~600ms）。
/// 先通知前端卸载本次会话（释放帧图 / 画布、清空选区），再隐藏
fn close(app: &AppHandle) {
    dlog("close");
    *STARTED.lock().unwrap() = None;
    if let Some(w) = app.get_webview_window(SHOT_LABEL) {
        let _ = w.emit_to(SHOT_LABEL, "screenshot-reset", ());
        let _ = w.hide();
    }
    // macOS：截图时激活了本应用，窗口隐藏后焦点不会自动还给之前的应用
    // （键盘输入落空），主动让出激活态
    #[cfg(target_os = "macos")]
    unsafe {
        use objc::runtime::Object;
        use objc::{class, msg_send, sel, sel_impl};
        let ns_app: *mut Object = msg_send![class!(NSApplication), sharedApplication];
        let _: () = msg_send![ns_app, deactivate];
    }
    *FRAME.lock().unwrap() = None;
    mousehook::set_picking(false);
}

/// 彻底销毁截图窗口（前端异常卡死时的兜底；之后按需重建）
fn destroy(app: &AppHandle) {
    dlog("destroy");
    *STARTED.lock().unwrap() = None;
    if let Some(w) = app.get_webview_window(SHOT_LABEL) {
        let _ = w.destroy();
    }
    *FRAME.lock().unwrap() = None;
    mousehook::set_picking(false);
}

/// 启动后预热截图窗口（隐藏创建、提前载入页面），首次截图即可秒开
pub fn prewarm(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        // 错开启动高峰（主窗口自身的预热 / 渲染）
        std::thread::sleep(Duration::from_millis(2500));
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            if app2.get_webview_window(SHOT_LABEL).is_none() {
                build_window(&app2);
            }
        });
    });
}

/// 点击相机卡片：撤掉条带窗口 → 抓屏 → 显示框选窗口。
/// 截图窗口常驻（隐藏）：帧抓好后把窗口挪到目标显示器，发 `screenshot-frame`，
/// 前端取帧、渲染后自行 show。窗口不存在（预热未完成 / 被销毁）时现建。
#[tauri::command]
pub fn start_screenshot(app: AppHandle) {
    dlog(&format!("start, existing={}", app.get_webview_window(SHOT_LABEL).is_some()));
    let started = *STARTED.lock().unwrap();
    if let Some(t) = started {
        let visible = app
            .get_webview_window(SHOT_LABEL)
            .map_or(false, |w| w.is_visible().unwrap_or(false));
        if visible || t.elapsed() < Duration::from_millis(STALE_MS) {
            return; // 正在截图 / 窗口正在载入
        }
        // 上次会话迟迟没显示出来（前端异常）：销毁窗口，等它真正消失再重新开始
        destroy(&app);
        std::thread::spawn(move || {
            for _ in 0..50 {
                if app.get_webview_window(SHOT_LABEL).is_none() {
                    start_screenshot(app);
                    return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        });
        return;
    }
    // macOS 未授权屏幕录制：抓到的只有壁纸，直接引导授权（条带不撤，提示显示在绳上）
    #[cfg(target_os = "macos")]
    if !mac_perm::allowed() {
        dlog("no screen capture permission");
        mac_perm::request();
        let _ = app.emit("screenshot-failed", "permission");
        return;
    }
    *STARTED.lock().unwrap() = Some(Instant::now());
    // 截图期间暂停顶部触发（鼠标在顶部框选时不唤出绳子）
    mousehook::set_picking(true);
    mousehook::set_revealed(false);
    mousehook::reset_triggers();
    crate::place_window(&app);
    if let Some(win) = app.get_webview_window("main") {
        crate::force_hide(&win);
    }
    dlog("main hidden");
    let Some(mon) = cursor_monitor(&app) else {
        dlog("cursor_monitor FAILED");
        *STARTED.lock().unwrap() = None;
        mousehook::set_picking(false);
        return;
    };
    // 关键：不能从命令线程直接调 run_on_main_thread —— 同步命令跑在主线程上，
    // v2 的 run_on_main_thread 检测到当前已在主线程时会**同步执行**闭包，
    // 而在 IPC 回调栈里同步 build() 新 webview 需要事件循环泵消息 → 死锁。
    // 因此窗口操作始终从独立线程投递。
    // 时序：先抓屏、后动窗口 —— 抓屏的 GDI 大块传输（BitBlt/GetDIBits）持有
    // GDI 全局锁，会拖慢主线程的窗口操作。
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(HIDE_SETTLE_MS));
        let t0 = Instant::now();
        let r = capture(&mon);
        dlog(&format!("capture ok={} in {}ms", r.is_ok(), t0.elapsed().as_millis()));
        match r {
            Ok(mut img) => {
                let t_j = Instant::now();
                match encode_preview_jpeg(&img) {
                    Ok(j) => {
                        dlog(&format!("jpeg {} bytes in {}ms", j.len(), t_j.elapsed().as_millis()));
                        img.jpeg = j;
                    }
                    Err(e) => dlog(&format!("jpeg encode FAILED: {e}")),
                }
                *FRAME.lock().unwrap() = Some(img);
                let app3 = app.clone();
                let _ = app.run_on_main_thread(move || present(&app3, &mon));
            }
            Err(e) => {
                eprintln!("screenshot capture: {e}");
                *STARTED.lock().unwrap() = None;
                mousehook::set_picking(false);
                // 广播：主窗口弹失败提示（无截图窗口需要关闭）
                let _ = app.emit("screenshot-failed", e);
            }
        }
    });
}

/// 帧已就绪：把（隐藏的）截图窗口铺满目标显示器，通知前端取帧。
/// 窗口不存在则现建 —— 新页面载入后会自己主动取一次帧
fn present(app: &AppHandle, mon: &tauri::Monitor) {
    let win = match app.get_webview_window(SHOT_LABEL) {
        Some(w) => w,
        None => match build_window(app) {
            Some(w) => w,
            None => {
                *STARTED.lock().unwrap() = None;
                *FRAME.lock().unwrap() = None;
                mousehook::set_picking(false);
                return;
            }
        },
    };
    let PhysicalSize { width, height } = *mon.size();
    let pos = mon.position();
    // macOS：tao 按窗口**当前所在屏**的缩放把物理坐标换成逻辑点，窗口从
    // 别的 DPI 的屏挪过来时会算错位置 / 尺寸；直接用目标屏自己的缩放换好逻辑值
    #[cfg(target_os = "macos")]
    {
        let k = mon.scale_factor().max(0.1);
        let _ = win.set_position(tauri::LogicalPosition::new(pos.x as f64 / k, pos.y as f64 / k));
        let _ = win.set_size(tauri::LogicalSize::new(width as f64 / k, height as f64 / k));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.set_position(tauri::PhysicalPosition::new(pos.x, pos.y));
        let _ = win.set_size(PhysicalSize::new(width, height));
    }
    let _ = win.emit_to(SHOT_LABEL, "screenshot-frame", ());
    dlog("present: frame event emitted");
}

/// 创建隐藏的置顶无边框截图窗口（前端载入冻结帧后自行 show）
fn build_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let t = Instant::now();
    let built = tauri::WebviewWindowBuilder::new(app, SHOT_LABEL, tauri::WebviewUrl::default())
        .title("Screenshot")
        .decorations(false)
        // 不透明：全屏冻结帧铺满窗口，透明没有意义；WebView2 透明窗口合成开销大
        .transparent(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .focused(true);
    // 创建即铺满（光标所在 / 主）显示器：不预设的话预热窗口是默认 800×600，
    // 首次截图才在 present() 里放大。macOS 隐藏窗口里的 WKWebView 暂停布局，
    // 放大后页面视口仍停在旧尺寸，首次截图只有顶部几百 px 可框选
    let built = match cursor_monitor(app) {
        Some(mon) => {
            let k = mon.scale_factor().max(0.1);
            let PhysicalSize { width, height } = *mon.size();
            let pos = mon.position();
            built
                .inner_size(width as f64 / k, height as f64 / k)
                .position(pos.x as f64 / k, pos.y as f64 / k)
        }
        None => built,
    };
    // macOS：应用未激活时首次点击不被吞掉（直接开始框选）
    #[cfg(target_os = "macos")]
    let built = built.accept_first_mouse(true);
    let built = built.build();
    dlog(&format!("build_window ok={} in {}ms", built.is_ok(), t.elapsed().as_millis()));
    match built {
        Ok(win) => {
            #[cfg(target_os = "macos")]
            mac_setup_window(&win);
            // 窗口被销毁（兜底 destroy / Alt+F4）：清理会话状态，下次按需重建
            win.on_window_event(|e| {
                if let tauri::WindowEvent::Destroyed = e {
                    *STARTED.lock().unwrap() = None;
                    *FRAME.lock().unwrap() = None;
                    mousehook::set_picking(false);
                }
            });
            Some(win)
        }
        Err(e) => {
            eprintln!("screenshot window: {e}");
            None
        }
    }
}

/// macOS 窗口层级与空间行为：
/// - always_on_top 只是 NSFloatingWindowLevel(3)，菜单栏(24) / Dock(20) 会盖在
///   冻结帧上面且可点击；提到 NSStatusWindowLevel(25) 盖住二者，同时仍低于
///   输入法候选框等弹出层(101)，文字标注时候选框不会被挡
/// - 窗口常驻复用：不设 CanJoinAllSpaces 的话，在别的桌面空间打开截图会被
///   强行切回窗口创建时所在的空间；FullScreenAuxiliary 允许盖在全屏应用上
#[cfg(target_os = "macos")]
fn mac_setup_window(win: &tauri::WebviewWindow) {
    use objc::runtime::Object;
    use objc::{msg_send, sel, sel_impl};
    const NS_STATUS_WINDOW_LEVEL: isize = 25;
    const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
    const STATIONARY: usize = 1 << 4;
    const IGNORES_CYCLE: usize = 1 << 6;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
    let Ok(ns) = win.ns_window() else { return };
    let ns = ns as *mut Object;
    unsafe {
        let _: () = msg_send![ns, setLevel: NS_STATUS_WINDOW_LEVEL];
        let _: () = msg_send![ns, setCollectionBehavior:
            CAN_JOIN_ALL_SPACES | STATIONARY | IGNORES_CYCLE | FULL_SCREEN_AUXILIARY];
    }
}

/// macOS 窗口透明度（显示过程中先透明、新帧画好后再不透明，见 screenshot_show）
#[cfg(target_os = "macos")]
fn mac_set_alpha(win: &tauri::WebviewWindow, a: f64) {
    use objc::runtime::Object;
    use objc::{msg_send, sel, sel_impl};
    if let Ok(ns) = win.ns_window() {
        unsafe {
            let _: () = msg_send![ns as *mut Object, setAlphaValue: a];
        }
    }
}

/// 显示截图窗口（前端帧图载入后调用）。
/// macOS：隐藏窗口里的 WKWebView 暂停渲染，直接显示会先露出上一次会话的
/// 残留画面；这里先以全透明显示（页面变为可见、恢复渲染），前端等新帧画好
/// 后再调 `screenshot_reveal` 恢复不透明。其它平台直接显示
#[tauri::command]
pub fn screenshot_show(app: AppHandle) {
    let Some(win) = app.get_webview_window(SHOT_LABEL) else { return };
    #[cfg(target_os = "macos")]
    mac_set_alpha(&win, 0.0);
    let _ = win.show();
    let _ = win.set_focus();
}

/// 见 `screenshot_show`
#[tauri::command]
pub fn screenshot_reveal(app: AppHandle) {
    #[cfg(target_os = "macos")]
    if let Some(win) = app.get_webview_window(SHOT_LABEL) {
        mac_set_alpha(&win, 1.0);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// 截图窗口取冻结帧：预览用 JPEG（几百 KB）；JPEG 编码失败时回退 BMP 组装
#[tauri::command]
pub fn screenshot_image() -> Result<tauri::ipc::Response, String> {
    let guard = FRAME.lock().unwrap();
    let fr = guard.as_ref().ok_or("no frame")?;
    if !fr.jpeg.is_empty() {
        return Ok(tauri::ipc::Response::new(fr.jpeg.clone()));
    }
    let pixel_len = fr.bgra.len() as u32;
    let file_size = 54u32 + pixel_len;
    let mut out = Vec::with_capacity(file_size as usize);
    // BITMAPFILEHEADER（14 字节）
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&file_size.to_le_bytes());
    out.extend_from_slice(&[0u8; 4]); // 保留字段
    out.extend_from_slice(&54u32.to_le_bytes()); // bfOffBits
    // BITMAPINFOHEADER（40 字节）
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(fr.w as i32).to_le_bytes());
    // 负高度 = 数据顶行在先（与 GetDIBits 用 -h 读出的排列一致）
    out.extend_from_slice(&(-(fr.h as i32)).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
    out.extend_from_slice(&32u16.to_le_bytes()); // biBitCount
    out.extend_from_slice(&0u32.to_le_bytes()); // biCompression = BI_RGB
    out.extend_from_slice(&pixel_len.to_le_bytes()); // biSizeImage
    out.extend_from_slice(&[0u8; 16]); // 分辨率 / 调色板字段
    out.extend_from_slice(&fr.bgra);
    Ok(tauri::ipc::Response::new(out))
}

/// 按原始像素坐标裁剪冻结帧（BGRA → RGBA，不改动帧本身）并叠加前端导出的标注层
/// （与裁剪区域同尺寸的透明底 PNG 的 base64）
fn compose(x: u32, y: u32, w: u32, h: u32, annot: Option<String>) -> Result<RgbaImage, String> {
    let mut cropped = {
        let guard = FRAME.lock().unwrap();
        let fr = guard.as_ref().ok_or("no frame")?;
        let x = x.min(fr.w.saturating_sub(1));
        let y = y.min(fr.h.saturating_sub(1));
        let w = w.min(fr.w - x).max(1);
        let h = h.min(fr.h - y).max(1);
        // 按行裁剪 BGRA 原始帧并转 RGBA（alpha 填 FF）。只处理选区，
        // 远小于整帧的逐像素转换；选区只有几十万像素，瞬间完成
        let stride = fr.w as usize * 4;
        let cw = w as usize;
        let mut rgba = Vec::with_capacity(cw * h as usize * 4);
        for row in 0..h as usize {
            let off = (y as usize + row) * stride + x as usize * 4;
            for px in fr.bgra[off..off + cw * 4].chunks_exact(4) {
                rgba.extend_from_slice(&[px[2], px[1], px[0], 255]);
            }
        }
        RgbaImage::from_raw(w, h, rgba).ok_or("bad crop buffer")?
    };
    if let Some(b64) = annot {
        use base64::Engine as _;
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) {
            if let Ok(layer) = image::load_from_memory(&bytes) {
                image::imageops::overlay(&mut cropped, &layer.to_rgba8(), 0, 0);
            }
        }
    }
    Ok(cropped)
}

fn encode_png(img: &RgbaImage) -> Result<Vec<u8>, String> {
    let mut png = Cursor::new(Vec::new());
    img.write_to(&mut png, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(png.into_inner())
}

/// 确认框选：(x, y, w, h) 为冻结帧原始像素坐标；annot 为前端导出的标注层
/// （无标注时为空）。裁剪 → 叠加标注 → 写入剪贴板并挂上绳子
/// （开启剪贴板监听时由 watcher 自动挂绳，否则直接存 PNG 挂绳，见 `clipboard::put_screenshot`）。
#[tauri::command]
pub fn screenshot_confirm(
    app: AppHandle,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    annot: Option<String>,
) -> Result<(), String> {
    let cropped = compose(x, y, w, h, annot)?;
    close(&app);
    let png = encode_png(&cropped)?;
    if let Some(path) = clipboard::put_screenshot(&app, &png, &cropped)? {
        let _ = app.emit("clip-new", serde_json::json!({ "paths": [path] }));
    }
    Ok(())
}

/// 下载：同 screenshot_confirm 裁剪 + 叠加标注，存为 PNG 到用户选择的路径，随后结束截图
#[tauri::command]
pub fn screenshot_save(
    app: AppHandle,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    annot: Option<String>,
    path: String,
) -> Result<(), String> {
    let png = encode_png(&compose(x, y, w, h, annot)?)?;
    std::fs::write(&path, png).map_err(|e| e.to_string())?;
    close(&app);
    Ok(())
}

/// 取消截图（Esc / 右键 / 取消按钮）
#[tauri::command]
pub fn screenshot_cancel(app: AppHandle) {
    close(&app);
}
