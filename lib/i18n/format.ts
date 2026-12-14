import type { Locale, TranslationParams } from "./types.ts";

type MessagesByLocale = Record<string, Record<string, string>>;

/**
 * 替换翻译消息中的简单插值占位符。
 * @param message 原始翻译消息
 * @param params 插值参数
 * @returns 完成参数替换后的消息
 */
export function interpolateMessage(message: string, params: TranslationParams = {}): string {
  return message.replace(/\{([\w.-]+)\}/g, (token, name: string) => {
    const value = params[name];
    return value === undefined ? token : String(value);
  });
}

/**
 * 从当前语言和英语语言包中解析消息。
 * @param locale 当前语言
 * @param key 翻译 key
 * @param messages 各语言的消息字典
 * @param params 可选的插值参数
 * @returns 翻译结果，缺失时返回 key
 */
export function translateMessage(
  locale: Locale,
  key: string,
  messages: MessagesByLocale,
  params: TranslationParams = {},
): string {
  const message = messages[locale]?.[key] ?? messages.en?.[key];
  if (message === undefined) {
    if (process.env.NODE_ENV !== "production") console.warn(`[i18n] Missing translation: ${key}`);
    return key;
  }
  return interpolateMessage(message, params);
}

/** Each unit, its length in ms, and the rounded count that moves on to the next unit. */
const RELATIVE_TIME_UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number, number]> = [
  ["second", 1_000, 60],
  ["minute", 60_000, 60],
  ["hour", 3_600_000, 24],
  ["day", 86_400_000, Number.POSITIVE_INFINITY],
];

/**
 * 按当前语言格式化相对时间。
 * @param date 要格式化的时间
 * @param locale 当前语言
 * @param now 用于测试或特殊场景的当前时间
 * @returns locale-aware 的相对时间文本
 */
export function formatRelativeTime(date: Date | string, locale: Locale, now = new Date()): string {
  const target = date instanceof Date ? date : new Date(date);
  const diffMs = target.getTime() - now.getTime();
  // The unit follows the rounded value: 59.6 s is "1 minute ago", not "60 seconds ago", and
  // 23.5 h is "1 day ago", not "24 hours ago".
  const [unit, divisor] = RELATIVE_TIME_UNITS.find(([, unitMs, limit]) => Math.abs(Math.round(diffMs / unitMs)) < limit)
    ?? RELATIVE_TIME_UNITS[RELATIVE_TIME_UNITS.length - 1];
  const value = Math.round(diffMs / divisor);
  return new Intl.RelativeTimeFormat(locale, { numeric: "always" }).format(value, unit);
}

/**
 * TypeScript 5.9's bundled lib declares no `Intl.DurationFormat`, although every
 * browser this app runs on except old Safari has it; the constructor is reached
 * through a shape so the call needs no ambient declaration to compile.
 */
type DurationFormatConstructor = new (locale?: string | string[], options?: { style?: string }) => {
  format(parts: Record<string, number>): string;
};

/**
 * 一段时长的紧凑显示：14s · 3m 5s · 1h 5m 3s。
 * @param ms 毫秒数
 * @param locale 当前语言
 * @returns 本地化的时长文本
 */
export function formatDuration(ms: number, locale: Locale): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const parts = {
    hours: Math.floor(total / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
  const DurationFormat = (Intl as unknown as { DurationFormat?: DurationFormatConstructor }).DurationFormat;
  // Baseline 2025-03-04, Safari 16.4. Where it is missing the same compact
  // shape is built by hand, which is what these rows showed before it —
  // including leaving a zero-valued unit out, as DurationFormat leaves it out.
  if (typeof DurationFormat !== "function") {
    const shown = [
      parts.hours > 0 ? `${parts.hours}h` : null,
      parts.minutes > 0 ? `${parts.minutes}m` : null,
      parts.seconds > 0 ? `${parts.seconds}s` : null,
    ].filter((unit): unit is string => unit !== null);
    return shown.length > 0 ? shown.join(" ") : "0s";
  }
  // `narrow` is what the hand-built shape already looked like, so English keeps
  // its letters and every other language gets its own units. Zero-valued units
  // are left out, so an all-zero duration formats to nothing.
  return new DurationFormat(locale, { style: "narrow" }).format(parts) || "0s";
}

/**
 * 今天只显示时刻；更早的时间和会话列表一样用相对时间。
 * @param timestamp 毫秒时间戳
 * @param locale 当前语言
 * @param now 用于测试或特殊场景的当前时间
 * @returns 今天的时刻，或更早时间的相对时间文本
 */
export function formatUpdatedTime(timestamp: number, locale: Locale, now = new Date()): string {
  const target = new Date(timestamp);
  if (Number.isNaN(target.getTime())) return "";
  const isToday = target.getFullYear() === now.getFullYear()
    && target.getMonth() === now.getMonth()
    && target.getDate() === now.getDate();
  if (isToday) return target.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return formatRelativeTime(target, locale, now);
}

export function formatRecentTime(date: Date, locale: Locale, now: Date): string {
  if (Number.isNaN(date.getTime())) return "";
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (date >= midnight) return formatShortRelativeTime(date, locale, now);
  midnight.setDate(midnight.getDate() - 1);
  if (date >= midnight) {
    return date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  }
  return date.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

const SHORT_TIME_UNITS: Record<Locale, { now: string; minute: string; hour: string; day: string; week: string; month: string; year: string }> = {
  en: { now: "now", minute: "m", hour: "h", day: "d", week: "w", month: "mo", year: "y" },
  "zh-CN": { now: "刚刚", minute: "分", hour: "小时", day: "天", week: "周", month: "个月", year: "年" },
  "zh-TW": { now: "剛剛", minute: "分", hour: "小時", day: "天", week: "週", month: "個月", year: "年" },
  ko: { now: "방금", minute: "분", hour: "시간", day: "일", week: "주", month: "개월", year: "년" },
  ru: { now: "сейчас", minute: "мин", hour: "ч", day: "д", week: "нед", month: "мес", year: "г" },
};

/**
 * 侧边栏右侧一列使用的紧凑相对时间（"5m"、"3小时"）。
 * @param date 要格式化的时间
 * @param locale 当前语言（未知语言按英语）
 * @param now 用于测试或特殊场景的当前时间
 * @returns 紧凑的相对时间文本；未来时间按“刚刚”，无效时间为空字符串
 */
export function formatShortRelativeTime(date: Date | string, locale: Locale, now = new Date()): string {
  const target = date instanceof Date ? date : new Date(date);
  const elapsedMs = now.getTime() - target.getTime();
  if (Number.isNaN(elapsedMs)) return "";
  const units = Object.hasOwn(SHORT_TIME_UNITS, locale) ? SHORT_TIME_UNITS[locale] : SHORT_TIME_UNITS.en;
  const elapsed = Math.max(0, elapsedMs);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return units.now;
  if (minutes < 60) return `${minutes}${units.minute}`;
  const hours = Math.floor(elapsed / 3_600_000);
  if (hours < 24) return `${hours}${units.hour}`;
  const days = Math.floor(elapsed / 86_400_000);
  if (days < 7) return `${days}${units.day}`;
  if (days < 30) return `${Math.floor(days / 7)}${units.week}`;
  if (days < 365) return `${Math.max(1, Math.floor(days / 30))}${units.month}`;
  return `${Math.floor(days / 365)}${units.year}`;
}
