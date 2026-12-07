import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import TriggerPicker from "./components/TriggerPicker";
import ScreenshotOverlay from "./components/ScreenshotOverlay";
import ImageViewer from "./components/ImageViewer";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { applyTheme, mediaTheme } from "./theme";
import { initI18n } from "./i18n";
import "./styles.css";

// 首帧前先用 WebView 已知的主题落地，避免渲染瞬间闪一下浅色
applyTheme(mediaTheme());
// 多语言初始化（地区识别：zh-* 中文，其它英文）
initI18n();

// 托盘「选择触发区域」打开的独立窗口复用同一页面，按窗口 label 分流
// 相机卡片打开的区域截图窗口同理
const label = getCurrentWindow().label;
const isPicker = label === "trigger-picker";
const isShot = label === "screenshot";
const isViewer = label === "image-viewer"; // 正文图片查看窗口

// 临时诊断：截图窗口的异常写入后端日志（排查完删除）
if (isShot) {
  const log = (msg: string) => void invoke("screenshot_log", { msg }).catch(() => {});
  log("page loaded");
  window.addEventListener("error", (e) => log(`error: ${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => log(`rejection: ${String(e.reason)}`));
  (window as unknown as { __shotLog: typeof log }).__shotLog = log;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isPicker ? (
      <TriggerPicker />
    ) : isShot ? (
      <ScreenshotOverlay />
    ) : isViewer ? (
      <ImageViewer />
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
