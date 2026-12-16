// Section builders shared by the four themes.
import { codes, code } from "../core/ontology.ts";
import type { Code } from "../core/ontology.ts";
import type { AppointmentView, View } from "../core/types.ts";
import { esc, codeHtml, fmtWeekday, stateCss } from "../core/format.ts";
import { icon } from "../ui/icons.ts";
import { toothName } from "../dental/fdi.ts";
import type { RenderContext } from "./types.ts";

/** A code attribute the registry guarantees; the caller states its shape. */
export const attrValue = <T>(c: Code, key: string): T => c.attrs?.[key] as T;

/** Last element of a non-empty list (`.at(-1)` that cannot be undefined). */
export const lastOf = <T>(xs: readonly T[]): T => {
  if (xs.length === 0) throw new Error("empty list");
  return xs[xs.length - 1];
};

export interface ToothMapOptions {
  title?: string;
  note?: string;
}

/** 3D tooth map section with state legend and findings list (`e2`). */
export function toothMapSection(v: View, opts: ToothMapOptions = {}): string {
  const counts = v.chart.counts;
  const legend = codes("tooth_state")
    .filter((s) => counts[s.id] > 0)
    .map(
      (s) =>
        `<button class="chip" data-act="pickstate" data-id="${s.id}"><span class="dot" style="--c:${stateCss(s.id)}"></span>${esc(s.names.zh)} ${counts[s.id]}</button>`,
    )
    .join("");
  const findings = v.chart.findings
    .filter((f) => f.state !== codes("tooth_state")[0].id)
    .map(
      (f) =>
        `<button class="finding" data-act="tooth" data-id="${f.fdi}"><span class="dot" style="--c:${stateCss(f.state)}"></span><span><b>${esc(toothName(f.fdi))}</b><small>${esc(f.note.zh)}</small></span><span class="tag">${codeHtml("tooth_state", f.state)}</span></button>`,
    )
    .join("");
  const missing = counts[lastOf(codes("tooth_state")).id] ?? 0;
  return `<section class="sec"><h3>${esc(opts.title ?? "我的牙齿地图")}<small>${v.chart.teeth_total - missing} 颗 · 可旋转</small></h3>
    <div class="card map"><div id="mouthSlot"></div><div class="legend">${legend}</div></div>
    ${opts.note ? `<p class="hint">${esc(opts.note)}</p>` : ""}
    ${findings ? `<div class="findings">${findings}</div>` : ""}</section>`;
}

/** Daily (`weekly` false) or weekly quests with a tick button (`j0`). */
export function questList(v: View, weekly: boolean): string {
  return v.quests
    .filter((q) => q.weekly === weekly)
    .map((q) => {
      const c = code("quest", q.id);
      return `<div class="quest ${q.done ? "done" : ""}"><span class="qi">${icon(String(attrValue<unknown>(c, "icon")), 22)}</span>
      <span><b>${esc(c.names.zh)}</b><small>+${q.xp} XP${weekly ? " · 本周" : ""}</small></span>
      <button class="tick" data-act="quest" data-id="${q.id}" aria-pressed="${q.done}" aria-label="${esc(c.names.zh)}">${icon("check", 22)}</button></div>`;
    })
    .join("");
}

/** Habit steppers, all habits or only `only` (`v2`). */
export function habitList(v: View, only?: readonly string[]): string {
  return codes("habit")
    .filter((h) => !only || only.includes(h.id))
    .map((h) => {
      const n = v.habits[h.id] ?? 0;
      return `<div class="hab"><span>${esc(h.names.zh)}<small>${esc(String(attrValue<unknown>(h, "unit")))}${attrValue<string>(h, "better") === "more" ? " · 越多越好" : " · 越少越好"}</small></span>
      <span class="step"><button data-act="habit" data-id="${h.id}" data-d="-1" aria-label="减少">${icon("minus", 18)}</button><output>${n}</output>
      <button data-act="habit" data-id="${h.id}" data-d="1" aria-label="增加">${icon("plus", 18)}</button></span></div>`;
    })
    .join("");
}

/** One appointment row, optionally with check-in / cancel buttons (`St`). */
export function appointmentRow(a: AppointmentView, ctx: RenderContext, actions = true): string {
  return `<div class="appt"><div class="ad"><b>${Number(a.date.slice(8))}</b><small>${Number(a.date.slice(5, 7))}月 · 周${fmtWeekday(a.date)}</small></div>
    <div><b>${codeHtml("service", a.service)}</b><small>${esc(a.time)} · ${esc(ctx.clinicName(a.clinic))} · ${esc(ctx.doctorName(a.doctor))} 医生</small>
    <small>${a.days_to === 0 ? "今天" : `还有 ${a.days_to} 天`}${a.booked_by !== a.person ? ` · ${esc(ctx.personName(a.booked_by))}代约` : ""}${a.accompanied_by ? ` · ${esc(ctx.personName(a.accompanied_by))}陪同` : ""}</small>
    ${actions ? `<span class="acts"><button class="btn sm ghost" data-act="checkin" data-id="${a.id}">签到码</button><button class="btn sm ghost" data-act="cancel" data-id="${a.id}">取消</button></span>` : ""}</div></div>`;
}

/** Badges of the person's segment, earned ones lit (`B2`). */
export function badgeGrid(v: View): string {
  const segment = v.person.segment;
  return codes("badge")
    .filter((b) => attrValue<string[]>(b, "segments").includes(segment))
    .map((b) => {
      const earned = v.badges.includes(b.id);
      return `<div class="badge ${earned ? "" : "off"}"><span>${icon(earned ? "star" : "shield", 22)}</span><b>${esc(b.names.zh)}</b></div>`;
    })
    .join("");
}

/** Family messages, own ones marked `me` (`gn`). */
export function messageList(v: Pick<View, "messages" | "person">, ctx: RenderContext): string {
  return v.messages
    .map(
      (m) => `<div class="msg ${m.from === v.person.id ? "me" : ""}"><span class="who">${esc(ctx.personName(m.from))}</span>
    ${m.kind === "voice" ? `<button class="voice" data-act="voice" data-id="${m.id}">▶ ${m.seconds}″</button>` : ""}
    <span class="txt">${esc(m.text.zh)}</span></div>`,
    )
    .join("");
}

/** The next appointment, or null (`b2`). */
export const nextAppointment = (v: View): AppointmentView | null => v.appointments[0] ?? null;
