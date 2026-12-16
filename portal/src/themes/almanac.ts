// Almanac theme (seniors): a Chinese wall-calendar page, big type, voice (`vn`).
import { codes, codeName } from "../core/ontology.ts";
import { esc, codeHtml, fmtMonthDay, fmtWeekday, weekdayZh } from "../core/format.ts";
import { icon } from "../ui/icons.ts";
import { lastOf, messageList, nextAppointment, questList, toothMapSection } from "./shared.ts";
import type { ThemeRenderer } from "./types.ts";

export const almanac: ThemeRenderer = {
  icons: ["sun", "tooth", "calendar", "user"],
  home(ctx) {
    const v = ctx.v;
    const day = v.almanac;
    const next = nextAppointment(v);
    const yiji = (kind: "yi" | "ji", advice: string[]) =>
      `<div class="c-yj"><span class="seal ${kind}">${kind === "yi" ? "宜" : "忌"}</span><span>${advice.map((a) => esc(codeName("advice", a))).join("<br>")}</span></div>`;
    const term = day.term_day === 0 ? `今日${esc(day.solar_term)}` : `${esc(day.solar_term)}第 ${day.term_day + 1} 天`;
    return `<header class="k-band"><span>${esc(day.lunar_year)}年 · ${esc(day.zodiac)}</span><b>${esc(day.lunar_month)}${esc(day.lunar_day)}</b></header>
      <section class="k-page"><b class="k-day">${day.day}</b><span class="k-sub">${day.month}月 · 星期${weekdayZh(day.weekday)} · ${term}</span></section>
      <section class="k-yiji">${yiji("yi", day.yi)}${yiji("ji", day.ji)}</section>
      ${next ? `<button class="k-next" data-act="tab" data-id="book"><span><b>${next.days_to}</b>${next.days_to === 0 ? "今天" : "天后"}</span><span><b>${fmtMonthDay(next.date)} · 去看牙</b><small>${esc(next.time)} ${esc(ctx.clinicName(next.clinic))}${next.accompanied_by ? `<br><em>${esc(ctx.personName(next.accompanied_by))}陪您去</em>` : ""}</small></span></button>` : `<button class="k-next" data-act="tab" data-id="book"><span>${icon("calendar", 30)}</span><span><b>约个时间看牙</b><small>点这里，一步一步来</small></span></button>`}
      <div class="pad"><button class="k-talk" data-act="talk">${icon("phone", 26)}按住说话，问医生</button><p class="k-hint">牙疼、假牙松了，说出来就行</p></div>
      ${v.messages.length ? `<section class="sec"><h3>家人留言</h3><div class="k-msgs">${messageList({ ...v, messages: v.messages.slice(0, 2) }, ctx)}</div></section>` : ""}`;
  },
  care(ctx) {
    const v = ctx.v;
    const prostheses = v.modules.prosthesis ?? [];
    const states = codes("tooth_state");
    const findings = v.chart.findings.filter((f) => f.state !== states[0].id && f.state !== lastOf(states).id);
    return `<section class="sec"><h3>今天要做的</h3><div class="card k-big">${questList(v, false)}${questList(v, true)}</div></section>
      ${findings.length ? `<section class="sec"><h3>牙齿情况</h3><div class="k-plain">${findings.map((f) => `<button data-act="tooth" data-id="${f.fdi}"><b>${codeHtml("tooth_state", f.state)}</b><span>${esc(f.note.zh)}</span></button>`).join("")}</div></section>` : ""}
      ${prostheses.length ? `<section class="sec"><h3>义齿护理</h3><div class="card k-big">${prostheses.map((p) => `<div class="k-row">${icon("shield", 26)}<span><b>${esc(p.label.zh)}</b><small>牙位 ${p.teeth.join("、")} · 睡前取下泡净</small></span></div>`).join("")}</div></section>` : ""}
      ${toothMapSection(v, { title: "牙齿地图", note: "用手指转一转，红色的要补，蓝色的已修好" })}
      <section class="sec"><h3>健康力</h3><div class="card k-score"><b>${v.score.total}</b><span>${v.score.total >= 85 ? "很好，继续保持" : v.score.total >= 70 ? "不错，再加把劲" : "需要多注意"}</span></div></section>`;
  },
  bookIntro(ctx) {
    const v = ctx.v;
    return v.appointments.length
      ? `<section class="sec"><h3>已约好的</h3><div class="card k-big">${v.appointments.map((a) => `<div class="k-row"><span class="k-dbox"><b>${Number(a.date.slice(8))}</b>${Number(a.date.slice(5, 7))}月</span><span><b>${codeHtml("service", a.service)}</b><small>周${fmtWeekday(a.date)} ${esc(a.time)} · ${esc(ctx.clinicName(a.clinic))}${a.accompanied_by ? ` · ${esc(ctx.personName(a.accompanied_by))}陪同` : ""}</small></span><button class="btn sm ghost" data-act="cancel" data-id="${a.id}">取消</button></div>`).join("")}</div></section>`
      : "";
  },
};
