// HTML and display helpers shared by the themes.
import { codeAttr, codeName } from "./ontology.ts";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes a value for HTML text or attributes; null/undefined become "". */
export const esc = (v: unknown): string => String(v ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

/** Escaped Chinese display name of a registry code. */
export const codeHtml = (domain: string, id: string): string => esc(codeName(domain, id));

const WEEKDAYS_ZH = ["一", "二", "三", "四", "五", "六", "日"];

/** Chinese weekday character of an ISO weekday (1 = 一 … 7 = 日). */
export const weekdayZh = (n: number): string => WEEKDAYS_ZH[n - 1];

/** "YYYY-MM-DD" → "M月D日". */
export function fmtMonthDay(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${month}月${day}日`;
}

/** "YYYY-MM-DD" → Chinese weekday character (local calendar). */
export function fmtWeekday(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return weekdayZh(((new Date(year, month - 1, day).getDay() + 6) % 7) + 1);
}

const ERROR_TEXT: Record<string, string> = {
  no_permission: "没有授权：需要对方在“我的”里授权给你",
  service_not_for_segment: "这项服务不适合这位家人",
  doctor_not_at_clinic: "这位医生不在这家门店",
  doctor_no_service: "这位医生不做这项服务",
  past_date: "不能预约过去的日期",
  slot_taken: "这个时段刚被约走了，换一个吧",
  closed: "这个时段不开放",
  quest_not_for_segment: "这个任务不适用",
  unknown_person: "找不到这位家人",
  vital_out_of_bounds: "这个读数不太可能，请再量一次",
  bad_value: "请输入数字",
  unknown_vital: "没有这项指标",
  unknown_medication: "没有这条用药计划",
  medication_not_for_person: "这条用药计划不属于这位家人",
};

/** User-facing text of an op error code. */
export const errorText = (errorCode: string): string => ERROR_TEXT[errorCode] ?? `出错了（${esc(errorCode)}）`;

/** "#rrggbb" → [r, g, b]. */
export const hexToRgb = (hex: string): [number, number, number] =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** Marker colour of a tooth state (grey when the state has none). */
export const stateRgb = (state: string): [number, number, number] =>
  hexToRgb(String(codeAttr<string>("tooth_state", state, "marker") ?? "#999999"));

/** CSS `rgb(r,g,b)` of a tooth state's marker colour. */
export const stateCss = (state: string): string => `rgb(${stateRgb(state).join(",")})`;
