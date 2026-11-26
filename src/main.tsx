import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import TriggerPicker from "./components/TriggerPicker";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { applyTheme, mediaTheme } from "./theme";
import { initI18n } from "./i18n";
import "./styles.css";

// 首帧前先用 WebView 已知的主题落地，避免渲染瞬间闪一下浅色
applyTheme(mediaTheme());
// 多语言初始化（地区识别：zh-* 中文，其它英文）
initI18n();

// 托盘「选择触发区域」打开的独立窗口复用同一页面，按窗口 label 分流
const isPicker = getCurrentWindow().label === "trigger-picker";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isPicker ? <TriggerPicker /> : <App />}
  </React.StrictMode>,
);
