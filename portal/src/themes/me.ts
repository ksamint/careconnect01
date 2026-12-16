// "Me" tab, shared by all themes: profile, theme picker, family, data sources (`yn`).
import { codes, ontology, registry } from "../core/ontology.ts";
import type { Api } from "../core/types.ts";
import { esc, codeHtml } from "../core/format.ts";
import { icon } from "../ui/icons.ts";
import { attrValue } from "./shared.ts";
import type { RenderContext } from "./types.ts";

/** Registry sections the me tab counts (beyond the typed core of `Registry`). */
interface RegistryStats {
  classes: unknown[];
  cqs: unknown[];
  metrics: { tier: string }[];
}

/** Label-mapping coverage of the demo HIS sample. */
interface MappingCoverage {
  coverage: { rows: number; distinct: number };
}

export function meTab(ctx: RenderContext, mode: Api["mode"]): string {
  const v = ctx.v;
  const person = v.person;
  const themeButtons = codes("theme")
    .map(
      (t) => `<button class="th th-${t.id}" data-act="theme" data-id="${t.id}" aria-pressed="${person.theme === t.id}">
      <span class="sw"><i></i><i></i><i></i></span><b>${esc(t.names.zh)}</b><small>${esc(String(attrValue<unknown>(t, "tagline")))}</small><em>${esc(String(attrValue<unknown>(t, "benchmark")))}</em>${person.theme === t.id ? `<span class="cur">${icon("check", 16)}当前</span>` : ""}</button>`,
    )
    .join("");
  const themeSource = person.theme_chosen_by
    ? `由${esc(ctx.personName(person.theme_chosen_by))}于 ${esc(person.theme_from)} 设置`
    : `按“${codeHtml("segment", person.segment)}”默认`;
  const family = v.family
    .map(
      (m) => `<div class="fam ${m.id === person.id ? "me" : ""}"><span class="av">${esc(m.initial)}</span>
      <span><b>${esc(m.name.zh)}${m.id === person.id ? "（我）" : ""}</b><small>${codeHtml("kinship", m.kinship)} · ${codeHtml("segment", m.segment)} · 健康力 ${m.total}</small></span>
      <select data-act="theme-for" data-id="${m.id}" aria-label="${esc(m.name.zh)}的主题">${codes("theme")
        .map((t) => `<option value="${t.id}" ${m.theme === t.id ? "selected" : ""}>${esc(t.names.zh)}</option>`)
        .join("")}</select>
      ${m.id === person.id ? "" : `<button class="btn sm ghost" data-act="actor" data-id="${m.id}">切换到 TA</button>`}</div>`,
    )
    .join("");
  const reg = registry as typeof registry & RegistryStats;
  const counts = {
    classes: reg.classes.length,
    codes: reg.domains.reduce((n, d) => n + d.codes.length, 0),
    cqs: reg.cqs.length,
  };
  const tiers = ["certified", "gates_passed", "exploratory"].map((tier) => reg.metrics.filter((m) => m.tier === tier).length);
  const mapping = ontology.mapping as MappingCoverage;
  return `<section class="sec"><div class="card prof"><span class="av big">${esc(person.initial)}</span><span><b>${esc(person.name.zh)}</b>
      <small>${person.age} 岁 · ${codeHtml("segment", person.segment)} · ${codeHtml("dentition", person.dentition)} · ${codeHtml("kinship", person.kinship)}</small><small>Lv.${v.score.level} · ${v.xp} XP · 上次检查 ${person.months_since_checkup} 个月前</small></span></div></section>
    <section class="sec"><h3>我的主题<small>${themeSource}</small></h3><div class="themes">${themeButtons}</div><p class="hint">主题只改变外观；四个主题读的是同一份本体和同一个后端，数据不变。</p></section>
    <section class="sec"><h3>家人<small>可为家人设主题，需要对方授权</small></h3><div class="card">${family}</div>
      <p class="hint">你可以代约：${v.can_book_for.map((p) => esc(ctx.personName(p))).join("、")}</p></section>
    <section class="sec"><h3>数据来源</h3><div class="card data">
      <div><b>本体 ${esc(registry.version)}</b><small>${counts.cqs} 个能力问题 · ${counts.classes} 个类 · ${counts.codes} 个代码</small></div>
      <div><b>${mode === "server" ? "Rust 后端服务" : "页内后端（Rust 契约测试通过）"}</b><small>${mode === "server" ? "POST /api/op" : "与 Rust 服务逐条比对 31 个调用"}</small></div>
      <div><b>指标分级</b><small>已认证 ${tiers[0]} · 通过校验 ${tiers[1]} · 探索性 ${tiers[2]}</small></div>
      <div><b>诊所标签映射</b><small>按行 ${(mapping.coverage.rows * 100).toFixed(1)}% · 按标签 ${(mapping.coverage.distinct * 100).toFixed(1)}% 自动接受（演示样本）</small></div>
      <button class="btn sm ghost" data-act="reset">${icon("reset", 16)}重置演示数据</button></div></section>
    <p class="foot">演示数据 · 虚构诊所 · 非医疗建议</p>`;
}
