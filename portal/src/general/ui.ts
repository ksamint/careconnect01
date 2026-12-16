// Theme-agnostic sections for the generic health portal: care-line switcher,
// whole-portal overview, body map, vitals, medicines and external care lines.
// Every theme styles them through its CSS variables (see general.css).
import { attr, code, codeName, codes } from "../core/ontology.ts";
import type { BodyFindingView, HealthView, VitalView } from "../core/health.ts";
import { esc, hexToRgb } from "../core/format.ts";
import { icon } from "../ui/icons.ts";

export interface GeneralContext {
  health: HealthView;
  personName: string;
  doctorName(id: string): string;
  /** Large-type variant (almanac theme). */
  big: boolean;
}

const stateCss = (state: string): string =>
  `rgb(${hexToRgb(String(attr<string>(code("finding_state", state), "marker") ?? "#999999")).join(",")})`;

const fmt = (v: number, vital: string): string => {
  const d = attr<number>(code("vital", vital), "decimals") ?? 0;
  return vital === "steps" ? v.toLocaleString("zh-CN") : v.toFixed(d);
};

const rangeText = (v: VitalView): string =>
  v.low !== null && v.high !== null
    ? `${fmt(v.low, v.id)}–${fmt(v.high, v.id)}`
    : v.low !== null
      ? `≥ ${fmt(v.low, v.id)}`
      : v.high !== null
        ? `≤ ${fmt(v.high, v.id)}`
        : "";

const statusText: Record<VitalView["status"], string> = { ok: "达标", low: "偏低", high: "偏高", none: "未记录" };

/** Tabs across care lines at the top of the care tab. */
export function careLineSwitcher(health: HealthView, current: string): string {
  const lines = health.care_lines.filter((l) => l.enrolled && !l.external);
  if (lines.length < 2) return "";
  return `<nav class="g-lines" aria-label="护理线">${lines
    .map(
      (l) =>
        `<button data-act="line" data-id="${l.id}" aria-pressed="${l.id === current}">${icon(String(attr<string>(code("care_line", l.id), "icon") ?? "star"), 18)}${esc(codeName("care_line", l.id))}</button>`,
    )
    .join("")}</nav>`;
}

/** Whole-portal overview for the home tab of every theme. */
export function healthOverview(ctx: GeneralContext): string {
  const h = ctx.health;
  const g = h.general;
  const lines = h.care_lines
    .map((l) => {
      const c = code("care_line", l.id);
      const tagline = attr<{ zh: string }>(c, "tagline")?.zh ?? "";
      const right = l.external
        ? `<span class="tag">${l.enrolled ? "已加入" : "院方邀请"}</span>`
        : l.score !== null
          ? `<em>${l.score}</em>`
          : `<span class="tag">未加入</span>`;
      const act = l.external ? `data-act="external" data-id="${l.id}"` : `data-act="line" data-id="${l.id}"`;
      return `<button class="g-line" ${act}><span class="qi">${icon(String(attr<string>(c, "icon") ?? "star"), 20)}</span><span><b>${esc(c.names.zh)}</b><small>${esc(tagline)}</small></span>${right}</button>`;
    })
    .join("");
  const due = g.meds.filter((m) => !m.taken);
  return `<section class="sec g-overview"><h3>全身健康<small>${esc(ctx.personName)} · 总健康力 ${h.overall}</small></h3>
  <div class="card"><div class="g-sum"><b>${h.overall}</b><span>口腔与全身<br>${g.attention ? `${g.attention} 项需要留意` : "各项都在目标内"}</span>
  <span class="g-meds">${g.meds_due ? `今日用药 ${g.meds_taken}/${g.meds_due}` : "今日无用药"}</span></div>
  ${due.length ? `<div class="g-due">${due.map((m) => `<button class="btn sm" data-act="med" data-id="${m.id}">${icon("check", 16)}${esc(codeName("med_slot", m.slot))} · ${esc(m.name.zh)}</button>`).join("")}</div>` : ""}
  </div><div class="card g-lines-card">${lines}</div></section>`;
}

/** 2D body map with a marker per recorded body site. */
export function bodyMap(findings: BodyFindingView[], selected: string): string {
  const byId = new Map(findings.map((f) => [f.site, f]));
  const dots = codes("body_site")
    .map((s) => {
      const f = byId.get(s.id);
      const x = attr<number>(s, "x") ?? 0;
      const y = attr<number>(s, "y") ?? 0;
      const fill = f ? stateCss(f.state) : "rgb(255,255,255)";
      const on = selected === s.id;
      return `<g class="g-site${f ? " has" : ""}" data-act="site" data-id="${s.id}" role="button" tabindex="0" aria-label="${esc(s.names.zh)}${f ? ` · ${esc(codeName("finding_state", f.state))}` : ""}">
        <circle cx="${x}" cy="${y}" r="${on ? 11 : 8}" fill="${fill}" stroke="${on ? "#141414" : "rgba(0,0,0,.35)"}" stroke-width="${on ? 3 : 1.5}"/>${f ? `<circle cx="${x}" cy="${y}" r="15" fill="none" stroke="${fill}" stroke-width="2" opacity=".55"/>` : ""}</g>`;
    })
    .join("");
  return `<svg class="g-body" viewBox="0 0 200 400" aria-label="身体地图">
    <g class="g-figure">
      <circle cx="100" cy="40" r="26"/>
      <rect x="90" y="62" width="20" height="18" rx="6"/>
      <path d="M62 84 Q100 74 138 84 Q150 88 150 104 L146 214 Q144 232 128 234 L72 234 Q56 232 54 214 L50 104 Q50 88 62 84Z"/>
      <path d="M52 92 Q36 98 34 118 L28 206 Q27 216 36 217 Q44 218 45 208 L54 126Z"/>
      <path d="M148 92 Q164 98 166 118 L172 206 Q173 216 164 217 Q156 218 155 208 L146 126Z"/>
      <path d="M72 232 L96 232 L94 376 Q93 388 82 388 Q72 388 72 376 L68 300Z"/>
      <path d="M128 232 L104 232 L106 376 Q107 388 118 388 Q128 388 128 376 L132 300Z"/>
    </g>${dots}</svg>`;
}

function sparkline(v: VitalView): string {
  const s = v.series;
  if (s.length < 2) return "";
  const lo = Math.min(...s, v.low ?? Infinity);
  const hi = Math.max(...s, v.high ?? -Infinity);
  const span = hi - lo || 1;
  const pts = s.map((x, i) => `${((i / (s.length - 1)) * 100).toFixed(1)},${(28 - ((x - lo) / span) * 24).toFixed(1)}`).join(" ");
  const band =
    v.low !== null && v.high !== null
      ? `<rect x="0" y="${(28 - ((v.high - lo) / span) * 24).toFixed(1)}" width="100" height="${(((v.high - v.low) / span) * 24).toFixed(1)}" class="g-band"/>`
      : "";
  return `<svg class="g-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">${band}<polyline points="${pts}"/></svg>`;
}

export function vitalsCard(vitals: VitalView[]): string {
  if (!vitals.length) return `<p class="hint">还没有指标记录。</p>`;
  return vitals
    .filter((v) => v.id !== "bp_dia")
    .map((v) => {
      const c = code("vital", v.id);
      const pair = attr<string>(c, "pair");
      const dia = pair ? vitals.find((x) => x.id === pair) : undefined;
      const value =
        v.latest === null ? "—" : dia && dia.latest !== null ? `${fmt(v.latest, v.id)}/${fmt(dia.latest, dia.id)}` : fmt(v.latest, v.id);
      const rated = v.low !== null || v.high !== null;
      const status = dia && dia.status !== "ok" && v.status === "ok" ? dia.status : v.status;
      const label = rated ? statusText[status] : "已记录";
      const name = dia ? "血压" : c.names.zh;
      return `<button class="g-vital ${status}" data-act="vital" data-id="${v.id}"><span class="qi">${icon(String(attr<string>(c, "icon") ?? "star"), 20)}</span>
        <span><b>${esc(name)}</b><small>${rated ? `目标 ${esc(rangeText(v))}${dia ? ` / ${esc(rangeText(dia))}` : ""} ${esc(v.unit)}` : `看趋势 · ${esc(v.unit)}`}</small></span>
        ${sparkline(v)}<span class="g-val"><em>${value}</em><small>${label}</small></span></button>`;
    })
    .join("");
}

export function medsCard(health: HealthView): string {
  const meds = health.general.meds;
  if (!meds.length) return `<p class="hint">没有用药计划。医生开药后会出现在这里。</p>`;
  return meds
    .map(
      (m) =>
        `<div class="hab g-med"><span><b>${esc(m.name.zh)}</b><small>${esc(codeName("med_slot", m.slot))} · ${esc(m.dose.zh)} · 已连续 ${m.streak} 天</small></span>
        <button class="tick" data-act="med" data-id="${m.id}" aria-pressed="${m.taken}" aria-label="${m.taken ? "已服用" : "标记已服用"}">${icon("check", 22)}</button></div>`,
    )
    .join("");
}

export function findingsList(ctx: GeneralContext): string {
  const fs = ctx.health.general.findings;
  if (!fs.length) return `<p class="hint">医生没有记录需要关注的部位。</p>`;
  return `<div class="findings">${fs
    .map(
      (f) =>
        `<button class="finding" data-act="site" data-id="${f.site}"><span class="dot" style="--c:${stateCss(f.state)}"></span><span><b>${esc(codeName("body_site", f.site))}</b><small>${esc(f.note.zh)}</small></span><span class="tag">${esc(codeName("finding_state", f.state))}</span></button>`,
    )
    .join("")}</div>`;
}

/** The general-health care tab (same structure in every theme). */
export function generalCare(ctx: GeneralContext, selectedSite: string): string {
  const g = ctx.health.general;
  return `<section class="sec"><h3>身体地图<small>全身健康 ${g.score} 分 · 点部位看记录</small></h3>
    <div class="card g-mapcard">${bodyMap(g.findings, selectedSite)}
      <div class="legend">${codes("finding_state")
        .filter((s) => s.id !== "normal")
        .map((s) => `<span class="chip"><span class="dot" style="--c:${stateCss(s.id)}"></span>${esc(s.names.zh)}</span>`)
        .join("")}</div></div>
    ${findingsList(ctx)}</section>
  <section class="sec"><h3>体征指标<small>点一下记录今天</small></h3><div class="card">${vitalsCard(g.vitals)}</div></section>
  <section class="sec"><h3>今日用药<small>${g.meds_due ? `${g.meds_taken}/${g.meds_due} 已服用` : ""}</small></h3><div class="card">${medsCard(ctx.health)}</div></section>
  <section class="sec"><h3>分项<small>权重见本体参数</small></h3><div class="card g-parts">
    <span><b>${g.parts.vitals}</b><small>指标</small></span><span><b>${g.parts.meds}</b><small>用药</small></span><span><b>${g.parts.findings}</b><small>部位</small></span></div></section>`;
}

/** Sheet: one body site. */
export function siteSheet(ctx: GeneralContext, site: string): string {
  const f = ctx.health.general.findings.find((x) => x.site === site);
  const name = esc(codeName("body_site", site));
  if (!f) return `<h3>${name}</h3><p class="big">医生没有在这里记录需要关注的情况。</p>`;
  return `<h3>${name} <small>${esc(codeName("finding_state", f.state))}</small></h3>
    <p class="big">${esc(f.note.zh)}</p>
    <dl class="kv"><dt>状态</dt><dd><span class="dot" style="--c:${stateCss(f.state)}"></span>${esc(codeName("finding_state", f.state))}</dd>
    <dt>记录</dt><dd>${esc(ctx.doctorName(f.recorded_by))} 医生 · ${f.months_ago} 个月前</dd>
    <dt>诊所原始标签</dt><dd>${esc(f.source_label)}</dd></dl>
    ${f.state === "watch" || f.state === "treat" ? `<button class="btn wide" data-act="tab" data-id="book">预约复诊</button>` : ""}`;
}

/** Sheet: log today's reading of a vital (blood pressure logs both values). */
export function vitalSheet(ctx: GeneralContext, vital: string): string {
  const c = code("vital", vital);
  const pair = attr<string>(c, "pair");
  const ids = pair ? [vital, pair] : [vital];
  const inputs = ids
    .map((id) => {
      const vc = code("vital", id);
      const v = ctx.health.general.vitals.find((x) => x.id === id);
      const step = attr<number>(vc, "step") ?? 1;
      return `<label class="g-in"><span>${esc(vc.names.zh)}<small>${esc(attr<string>(vc, "unit") ?? "")}</small></span>
        <input type="number" inputmode="decimal" name="${id}" step="${step}" min="${attr<number>(vc, "min") ?? 0}" max="${attr<number>(vc, "max") ?? 9999}" value="${v?.latest ?? ""}"></label>`;
    })
    .join("");
  return `<h3>记录${esc(pair ? "血压" : c.names.zh)} <small>今天 · 覆盖今日已有读数</small></h3>
    <form class="g-form" data-form="vital" data-id="${vital}">${inputs}
    <button class="btn wide" type="submit">保存</button></form>
    <p class="hint">目标范围是演示值，不是诊断标准；不舒服请直接联系医生。</p>`;
}

/** Sheet: an external care line (e.g. the oncology ePRO app). */
export function externalSheet(line: string, enrolled: boolean): string {
  const c = code("care_line", line);
  const href = attr<string>(c, "href") ?? "#";
  const tagline = attr<{ zh: string }>(c, "tagline")?.zh ?? "";
  return `<h3>${esc(c.names.zh)} <small>${enrolled ? "已加入" : "院方邀请加入"}</small></h3>
    <p class="big">${esc(tagline)}</p>
    <p class="hint">这条护理线由独立的研究系统承载，数据不保存在门户里；门户只负责入口和提醒。</p>
    <a class="btn wide" href="${esc(href)}" target="_blank" rel="noopener">${icon("shield", 18)}打开 ${esc(c.names.zh)}</a>`;
}
