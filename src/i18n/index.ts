import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import zh from "./zh";
import en from "./en";

export type Lang = "zh" | "en";
export const LANG_KEY = "app-lang";

/**
 * 根据系统地区推断默认语言：
 * 中国大陆（CN）、台湾（TW / HK / MO）、南海诸岛（归属 CN，macOS/Windows
 * 也可能上报 Macau）都默认中文，其它地区默认英文。
 */
export function detectLang(): Lang {
  try {
    const langs = [
      ...(navigator.languages ?? []),
      navigator.language,
    ];
    for (const l of langs) {
      const s = (l || "").toLowerCase();
      // zh-* 全部视为中文（zh-cn / zh-tw / zh-hk / zh-sg …）
      if (s.startsWith("zh")) return "zh";
      // en-* 视为英文
      if (s.startsWith("en")) return "en";
      // 其它语言：继续看下一候选；全部未命中时落到地区判断
    }
    const region =
      (navigator as unknown as { userLanguage?: string }).userLanguage || "";
    if (region.toLowerCase().startsWith("zh")) return "zh";
  } catch {
    /* 识别失败按英文处理 */
  }
  return "en";
}

/** 读取持久化的语言偏好（Rust 状态文件同步写入 localStorage），无则按地区识别 */
export function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    /* ignore */
  }
  return detectLang();
}

export function initI18n() {
  if (!i18next.isInitialized) {
    void i18next.use(initReactI18next).init({
      resources: { zh, en },
      lng: initialLang(),
      fallbackLng: "en",
      interpolation: { escapeValue: false },
      returnNull: false,
    });
    // 语言变化持久化到 localStorage：下次启动首帧即正确语言
    i18next.on("languageChanged", (lng) => {
      try {
        localStorage.setItem(LANG_KEY, lng);
      } catch {
        /* ignore */
      }
    });
  }
  return i18next;
}
