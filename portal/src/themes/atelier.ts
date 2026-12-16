// Atelier theme (women 35–55): private smile archive and design preview (`kn`).
import { codes, code, codeName } from "../core/ontology.ts";
import { esc, codeHtml, fmtMonthDay } from "../core/format.ts";
import { appointmentRow, badgeGrid, habitList, nextAppointment, questList, toothMapSection } from "./shared.ts";
import type { ThemeRenderer } from "./types.ts";

/** Tooth colour of a shade, interpolated over the shade order (`X1`). */
const shadeRgb = (shade: string): string => {
  const t = (code("shade", shade).order ?? 8) / 15;
  const mix = (from: number, to: number) => Math.round(from + (to - from) * t);
  return `rgb(${mix(252, 222)},${mix(249, 196)},${mix(242, 140)})`;
};

/** Smile analysis drawing with golden-ratio guides (`f5`). */
function smileAnalysisSvg(shade: string, width = 346, height = 150): string {
  const fill = shadeRgb(shade);
  return `<svg width="${width}" height="${height}" viewBox="0 10 346 150" role="img" aria-label="微笑分析">
    <path d="M30 74 Q90 50 140 58 Q173 48 206 58 Q256 50 316 74 Q290 140 173 146 Q56 140 30 74 Z" fill="#5a1e35" stroke="#d9b98f" stroke-width="1.2"/>
    <path d="M58 80 Q173 98 288 80 L282 96 Q173 130 64 96 Z" fill="${fill}"/>
    <g stroke="#cdbfae" stroke-width="1"><path d="M146 81v34M200 81v34M116 79v31M230 79v31M92 77v24M254 77v24"/></g>
    <path d="M64 100 Q173 136 282 100" fill="none" stroke="#f2d7b3" stroke-width="1.2" stroke-dasharray="3 4"/>
    <g fill="none" stroke="#d9b98f" stroke-width="1"><path d="M73 30v14M92 30v14M116 30v14M146 30v14M200 30v14M230 30v14M254 30v14M273 30v14M73 37h200"/></g>
    <g font-family="Cormorant Garamond, serif" font-size="12" fill="#f2d7b3" text-anchor="middle"><text x="173" y="24">1.618</text><text x="131" y="24">1</text><text x="215" y="24">1</text><text x="104" y="24">.618</text><text x="242" y="24">.618</text></g></svg>`;
}

/** Before/after comparison with a drag slider (`h5`). */
function beforeAfter(now: string, after: string, split: number): string {
  const mouth = (fill: string) =>
    `<svg viewBox="0 0 346 230" preserveAspectRatio="xMidYMid slice"><rect width="346" height="230" fill="#5a1e35"/><path d="M18 98 Q80 66 136 76 Q173 64 210 76 Q266 66 328 98 Q298 186 173 194 Q48 186 18 98 Z" fill="#7a2c47"/><path d="M50 106 Q173 124 296 106 L290 122 Q173 160 56 122 Z" fill="${fill}"/><g stroke="#b9ab96" stroke-width="1" opacity=".6"><path d="M151 107v38M195 107v38M128 105v36M218 105v36M107 103v30M239 103v30M86 101v24M260 101v24"/></g></svg>`;
  return `<div class="ba"><div class="ba-l">${mouth(shadeRgb(now))}</div><div class="ba-r" style="width:${split}%">${mouth(shadeRgb(after))}</div>
    <i style="left:${split}%"></i><span class="t1">设计后 · ${esc(codeName("shade", after))}</span><span class="t2">现在 · ${esc(codeName("shade", now))}</span></div>
    <label class="slide">拖动对比<input type="range" id="baSplit" min="10" max="90" value="${split}"></label>`;
}

export const atelier: ThemeRenderer = {
  icons: ["user", "sparkle", "calendar", "user"],
  home(ctx) {
    const v = ctx.v;
    const modules = v.modules;
    const shade = modules.shade;
    const plans = modules.care_plan ?? [];
    const pendingStates = codes("tooth_state")
      .slice(1, 3)
      .map((c) => c.id);
    const pending = v.chart.findings.filter((f) => pendingStates.includes(f.state));
    const membership = modules.membership;
    const figure = shade
      ? `<div class="a-num"><b>${shade.smile_age.estimate}</b><span>笑容年龄 · AI 估算，仅供参考<br>实际 ${shade.smile_age.age} 岁</span></div>`
      : `<div class="a-num"><b>${v.score.total}</b><span>健康力<br>${esc(v.score.grade)} 级</span></div>`;
    const headline =
      shade && shade.smile_age.estimate < shade.smile_age.age
        ? `你的笑容，<br>比年龄年轻 ${shade.smile_age.age - shade.smile_age.estimate} 岁`
        : "你的微笑档案";
    return `<section class="a-hero"><div class="a-row"><span class="a-tag">${membership ? `${codeHtml("membership_tier", membership.tier)}会员 · ` : ""}${esc(v.person.name.zh)}</span><span class="a-av">${esc(v.person.initial)}</span></div>
      <h1>${headline}</h1>${figure}${smileAnalysisSvg(shade ? shade.current : codes("shade")[8].id)}
      <div class="a-chips"><div><small>色阶</small><b>${shade ? `${esc(codeName("shade", shade.history[0]))} → ${esc(codeName("shade", shade.current))}` : "未测量"}</b></div><div><small>牙齿状况</small><b>${Math.round(v.score.teeth)}</b></div><div><small>清洁</small><b>${Math.round(v.score.clean)}</b></div></div></section>
      <section class="sec"><h3>本季护理<small>${plans.length + pending.length} 项</small></h3><div class="a-list">
        ${plans.map((p) => `<div class="a-item"><span><b>${codeHtml("service", p.service)} · 第 ${p.steps_done + 1} / ${p.steps_total} 次</b><small>${p.next_date ? `${fmtMonthDay(p.next_date)} 已约` : "待预约"} · ${esc(p.note.zh)}</small></span><span class="a-steps">${Array.from({ length: p.steps_total }, (_, i) => `<i class="${i < p.steps_done ? "on" : ""}"></i>`).join("")}</span></div>`).join("")}
        ${pending.map((f) => `<button class="a-item" data-act="tooth" data-id="${f.fdi}"><span><b>${esc(f.note.zh.split("，")[0])}</b><small>FDI ${f.fdi} · ${esc(f.source_label)}</small></span><span class="a-badge">${codeHtml("tooth_state", f.state)}</span></button>`).join("")}
      </div><button class="a-cta" data-act="tab" data-id="care">预览我的理想笑容</button></section>`;
  },
  care(ctx, opts) {
    const v = ctx.v;
    const shade = v.modules.shade;
    const brightest = codes("shade")[0].id;
    const options = codes("shade")
      .map((c) => `<option value="${c.id}" ${shade && c.id === shade.current ? "selected" : ""}>${esc(c.names.zh)}</option>`)
      .join("");
    return `<section class="a-hero tight"><h1>治疗前，先看见结果</h1>${beforeAfter(shade ? shade.current : codes("shade")[8].id, brightest, opts.split)}</section>
      <section class="sec"><h3>色阶记录<small>${shade ? `已提亮 ${shade.gain} 级` : "还没有记录"}</small></h3><div class="card">
        <div class="a-shades">${(shade?.history ?? []).map((s) => `<span><i style="height:${(16 - (code("shade", s).order ?? 0)) * 4}px"></i>${esc(codeName("shade", s))}</span>`).join("")}</div>
        <div class="row"><select id="shadeSel" aria-label="本周色阶">${options}</select><button class="btn" data-act="shade">记录本周色阶</button></div></div></section>
      ${toothMapSection(v, { title: "牙位档案" })}
      <section class="sec"><h3>日常护理</h3><div class="card">${questList(v, false)}${questList(v, true)}</div></section>
      <section class="sec"><h3>本周习惯</h3><div class="card">${habitList(v, ["brush", "floss", "stain", "sugar", "sensitivity"])}</div></section>
      <section class="sec"><h3>礼遇徽章</h3><div class="badges">${badgeGrid(v)}</div></section>`;
  },
  bookIntro(ctx) {
    const v = ctx.v;
    const next = nextAppointment(v);
    const membership = v.modules.membership;
    return `<section class="a-hero tight"><div class="a-row"><span class="a-av">林</span><span><b class="serif">林顾问</b><small>你的专属顾问 · 在线</small></span></div>
      <div class="a-bubble">${next ? `${esc(v.person.name.zh)}，${fmtMonthDay(next.date)} ${esc(next.time)} 的${codeHtml("service", next.service)}已为您留好，${esc(ctx.doctorName(next.doctor))}医生，${esc(ctx.clinicName(next.clinic))}。车位与独立诊室已预留。` : `${esc(v.person.name.zh)}，想约什么时间？告诉我，我来安排医生、诊室和车位。`}</div></section>
      ${membership ? `<section class="sec"><div class="card a-mem"><div><small>${codeHtml("membership_tier", membership.tier)}会员积分</small><b>${membership.points.toLocaleString("en")}</b></div><span>${membership.next_tier ? `再积 ${membership.to_next.toLocaleString("en")}<br>升级 ${codeHtml("membership_tier", membership.next_tier)}` : "最高等级"}</span></div></section>` : ""}
      ${v.appointments.length ? `<section class="sec"><h3>行程</h3><div class="card">${v.appointments.map((a) => appointmentRow(a, ctx)).join("")}</div></section>` : ""}`;
  },
};
