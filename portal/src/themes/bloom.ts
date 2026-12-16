// Bloom theme (young women): cycle-aware care, aligners, smile journal (`G1`).
import { codes, code, codeName } from "../core/ontology.ts";
import type { I18n } from "../core/ontology.ts";
import type { View } from "../core/types.ts";
import { esc, codeHtml } from "../core/format.ts";
import { attrValue, badgeGrid, habitList, questList, toothMapSection } from "./shared.ts";
import type { ThemeRenderer } from "./types.ts";

interface PhaseStart {
  id: string;
  from: number;
}

const phaseFrom = (phases: readonly PhaseStart[], id: string): number => {
  const p = phases.find((x) => x.id === id);
  if (!p) throw new Error(`cycle phase ${id} missing`);
  return p.from;
};

/** Cycle ring: day marker, and phase arcs when `phases` is given (`Dn`). */
function cycleRing(day: number, length: number, phases: readonly PhaseStart[] | null): string {
  const point = (d: number): [number, number] => {
    const angle = ((d - 1) / length) * 2 * Math.PI;
    return [195 + 138 * Math.sin(angle), 165 - 138 * Math.cos(angle)];
  };
  const arc = (from: number, to: number, stroke: string) => {
    const [x0, y0] = point(from);
    const [x1, y1] = point(to);
    const large = (to - from) / length > 0.5 ? 1 : 0;
    return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)} A138 138 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="26"/>`;
  };
  const ids = codes("cycle_phase").map((c) => c.id);
  const [mx, my] = point(day + 0.5);
  return `<svg viewBox="0 0 390 330" class="b-ring" role="img" aria-label="周期第 ${day} 天">
    <circle cx="195" cy="165" r="138" fill="none" stroke="#ece6dc" stroke-width="26"/>
    ${phases ? arc(1, phaseFrom(phases, ids[1]), "#f0412f") + arc(phaseFrom(phases, ids[2]), phaseFrom(phases, ids[3]), "#cbbcff") : day > 1 ? arc(1, day + 0.5, "#f0412f") : ""}
    <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="17" fill="#141414"/><text x="${mx.toFixed(1)}" y="${(my + 5).toFixed(1)}" text-anchor="middle" font-family="Space Grotesk, sans-serif" font-size="14" font-weight="700" fill="#faf7f2">${day}</text></svg>`;
}

/** Small lips thumbnail in the shade's colour (`m5`). */
const lipsThumb = (shade: string): string => {
  const t = (code("shade", shade).order ?? 8) / 15;
  const mix = (from: number, to: number) => Math.round(from + (to - from) * t);
  return `<svg width="62" height="34" viewBox="0 0 62 34" aria-hidden="true"><path d="M4 12 Q31 2 58 12 Q50 32 31 32 Q12 32 4 12 Z" fill="#b8334a"/><path d="M9 14 Q31 20 53 14 L51 20 Q31 28 11 20 Z" fill="rgb(${mix(253, 228)},${mix(250, 207)},${mix(245, 159)})"/></svg>`;
};

export interface BloomRenderer extends ThemeRenderer {
  /** Shareable smile-journal card. */
  shareCard(v: View): string;
}

export const bloom: BloomRenderer = {
  icons: ["sun", "shield", "calendar", "user"],
  home(ctx) {
    const v = ctx.v;
    const modules = v.modules;
    const cycle = modules.cycle;
    const aligner = modules.aligner;
    const shade = modules.shade;
    const phases = codes("cycle_phase").map((c) => ({
      id: c.id,
      from: Number(attrValue<unknown>(c, "from_day")),
    }));
    const centre = cycle
      ? `<small>今天的牙龈</small><b>${esc(String(attrValue<I18n>(code("cycle_phase", cycle.phase), "gum").zh))}</b><em>${codeHtml("cycle_phase", cycle.phase)} · 第 ${cycle.day} 天</em>`
      : `<small>连续打卡</small><b>${v.streak} 天</b><em>健康力 ${v.score.total}</em>`;
    const chips = ["gum_bleed", "sensitivity", "sugar", "stain"]
      .map(
        (h) =>
          `<button class="b-chip" data-act="habit" data-id="${h}" data-d="1">${esc(codeName("habit", h))} +1 <span>${v.habits[h] ?? 0}</span></button>`,
      )
      .join("");
    return `<header class="b-top"><div><small>${esc(v.today.slice(5).replace("-", "月"))}日</small><b>Hi ${esc(v.person.name.zh)}</b></div>
      ${cycle ? `<span class="b-pill"><i></i>${codeHtml("cycle_phase", cycle.phase)}第 ${cycle.day} 天</span>` : `<span class="b-pill"><i></i>连胜 ${v.streak} 天</span>`}</header>
      <section class="b-ringbox">${cycle ? cycleRing(cycle.day, cycle.length, phases) : cycleRing(Math.min(v.streak, 13), 14, null)}<div class="b-centre">${centre}</div></section>
      <div class="pad"><small class="muted">一键记录</small><div class="b-chips">${chips}</div></div>
      <div class="pad b-cards">
        ${aligner ? `<button class="b-card lilac" data-act="tab" data-id="care"><small>隐形矫正</small><b>${aligner.tray}<span>/${aligner.total}</span></b><em>今天已戴 ${aligner.wear_today_h} h · 还差 ${Math.max(0, aligner.target_h - aligner.wear_today_h)} h</em></button>` : `<button class="b-card lilac" data-act="tab" data-id="care"><small>健康力</small><b>${v.score.total}</b><em>${esc(v.score.grade)} 级 · 看看哪里能提</em></button>`}
        <button class="b-card red" data-act="share"><small>笑容打卡</small><b>W${(shade?.history.length ?? 0) || 1}</b><em>${shade ? `已提亮 ${shade.gain} 级` : "拍第一张"}</em></button>
      </div>`;
  },
  care(ctx) {
    const v = ctx.v;
    const aligner = v.modules.aligner;
    const ticks = aligner
      ? Array.from(
          { length: aligner.total },
          (_, i) => `<i class="${i < aligner.tray - 1 ? "on" : i === aligner.tray - 1 ? "now" : ""}"></i>`,
        ).join("")
      : "";
    return `${
      aligner
        ? `<section class="b-al"><small>隐形矫正 · 第 ${aligner.tray} / ${aligner.total} 副</small><h1>已经走了 ${aligner.progress_pct}%</h1><div class="b-ticks">${ticks}</div>
      <div class="b-two"><div class="ink"><small>今天佩戴</small><b>${aligner.wear_today_h}<span>h</span></b><i><b style="width:${Math.min(100, (aligner.wear_today_h / aligner.target_h) * 100)}%"></b></i><small>目标 ${aligner.target_h} h</small></div>
      <div class="red"><small>换下一副</small><b>${aligner.next_change_in_days}<span>天</span></b><small>每副戴满再换</small></div></div></section>`
        : ""
    }
      <section class="sec"><h3>今天<small>全部完成连胜 +1</small></h3><div class="card">${questList(v, false)}${questList(v, true)}</div></section>
      ${toothMapSection(v, { title: "我的牙齿" })}
      <section class="sec"><h3>本周记录</h3><div class="card">${habitList(v)}</div></section>
      <section class="sec"><h3>徽章</h3><div class="badges">${badgeGrid(v)}</div></section>`;
  },
  shareCard(v) {
    const shade = v.modules.shade;
    const recent = (shade?.history ?? []).slice(-4);
    return `<div class="b-share"><div class="row sp"><small>SMILE JOURNAL</small><small>W1 — W${shade?.history.length ?? 0}</small></div>
      <b class="big">${shade?.history.length ?? 0} 周，<br>笑起来不躲镜头了</b>
      <div class="b-thumbs">${recent.map((s, i) => `<span class="${i === recent.length - 1 ? "on" : ""}">${lipsThumb(s)}<em>${esc(codeName("shade", s))}</em></span>`).join("")}</div>
      <div class="b-stats"><span><b>+${shade?.gain ?? 0}</b>色阶提亮</span><span><b>${v.streak}</b>天连续</span><span><b>${v.modules.aligner ? `${v.modules.aligner.progress_pct}%` : v.score.total}</b>${v.modules.aligner ? "矫正进度" : "健康力"}</span></div>
      <small>齿乐园 SmileQuest · ${esc(v.person.name.zh)}的笑容日记</small></div>`;
  },
};
