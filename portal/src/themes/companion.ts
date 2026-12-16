// Companion theme (children): a tooth pet that grows with care (`Fn`).
import { codes, code, codeName } from "../core/ontology.ts";
import { esc, codeHtml } from "../core/format.ts";
import { icon } from "../ui/icons.ts";
import {
  attrValue,
  appointmentRow,
  badgeGrid,
  habitList,
  nextAppointment,
  questList,
  toothMapSection,
} from "./shared.ts";
import type { ThemeRenderer } from "./types.ts";

/** The tooth pet: crown, wings and face by stage; `sleepy` closes its eyes (`x1`). */
export function petSvg(stage: string | null, sleepy: boolean, size = 150): string {
  const stages = codes("pet_stage").map((s) => s.id);
  const rank = Math.max(0, stages.indexOf(String(stage)));
  const crown =
    rank >= 1
      ? `<path d="M20 4l10-18 10 16 10-20 10 20 10-16 10 18" fill="#ffc531" stroke="#1f1b2e" stroke-width="3" stroke-linejoin="round" transform="translate(0 ${rank >= 3 ? -6 : 0}) scale(1 ${rank >= 3 ? 1.4 : 1})"/>`
      : "";
  const wings =
    rank >= 2
      ? '<path d="M10 70 Q-20 140 6 168 L40 120 Z M130 70 Q160 140 134 168 L100 120 Z" fill="#ff6b5a" stroke="#1f1b2e" stroke-width="3"/>'
      : "";
  const eyes = sleepy
    ? '<path d="M34 62q10-8 20 0M86 62q10-8 20 0" fill="none" stroke="#1f1b2e" stroke-width="4" stroke-linecap="round"/>'
    : '<circle cx="44" cy="60" r="8" fill="#1f1b2e"/><circle cx="96" cy="60" r="8" fill="#1f1b2e"/><circle cx="47" cy="57" r="2.5" fill="#fff"/><circle cx="99" cy="57" r="2.5" fill="#fff"/>';
  const mouth = sleepy
    ? '<ellipse cx="70" cy="92" rx="11" ry="9" fill="#1f1b2e"/>'
    : '<path d="M50 86q20 22 40 0" fill="#ff6b5a" stroke="#1f1b2e" stroke-width="4" stroke-linejoin="round"/>';
  return `<svg width="${size}" height="${size * 1.25}" viewBox="-14 -24 168 200" role="img" aria-label="牙宝 ${esc(codeName("pet_stage", String(stage)))}">
    ${wings}<path d="M30 8C8 8 0 30 2 52c3 26 16 40 20 66 3 22 8 52 24 52 13 0 14-34 24-34s11 34 24 34c16 0 21-30 24-52 4-26 17-40 20-66 2-22-6-44-28-44-16 0-22 8-40 8S46 8 30 8z" fill="#fffdf6" stroke="#1f1b2e" stroke-width="4"/>
    ${eyes}<ellipse cx="38" cy="80" rx="10" ry="6" fill="#ffb3a7"/><ellipse cx="102" cy="80" rx="10" ry="6" fill="#ffb3a7"/>${mouth}${crown}</svg>`;
}

export const companion: ThemeRenderer = {
  icons: ["tooth", "list", "calendar", "user"],
  home(ctx) {
    const v = ctx.v;
    const daily = v.quests.filter((q) => !q.weekly);
    const done = daily.filter((q) => q.done).length;
    const sleepy = done === 0;
    const bubble =
      done === 0
        ? "今天还没刷牙，<br>牙宝有点困……"
        : done < daily.length
          ? `再完成 ${daily.length - done} 个任务，<br>牙宝就满血啦！`
          : "今天全部完成，<br>牙宝好开心！";
    const score = v.score;
    const growPct = Math.round(((v.xp - score.level_floor) / (score.level_next - score.level_floor)) * 100);
    const next = nextAppointment(v);
    const tiles = daily
      .slice(0, 3)
      .map((q) => {
        const c = code("quest", q.id);
        return `<button class="tile ${q.done ? "on" : ""}" data-act="quest" data-id="${q.id}" aria-pressed="${q.done}"><span>${icon(q.done ? "check" : String(attrValue<unknown>(c, "icon")), 20)}</span><b>${esc(c.names.zh)}</b><small>${q.done ? "已完成" : `+${q.xp} 宝石`}</small></button>`;
      })
      .join("");
    return `<header class="c-top"><span class="av">${esc(v.person.initial)}</span><span><b>${esc(v.person.name.zh)}的牙宝</b><small>${codeHtml("segment", v.person.segment)} · ${v.person.age} 岁</small></span>
      <span class="pill flame">${icon("flame", 16)}${v.streak}</span><span class="pill gem">${icon("star", 16)}${v.xp}</span></header>
      <section class="c-scene">
        <svg class="sky" viewBox="0 0 358 392" preserveAspectRatio="none" aria-hidden="true"><circle cx="292" cy="62" r="30" fill="#ffe27a"/><ellipse cx="90" cy="70" rx="44" ry="16" fill="#fff" opacity=".85"/><ellipse cx="120" cy="60" rx="30" ry="14" fill="#fff" opacity=".85"/><path d="M0 300 Q90 262 180 290 T358 280 V392 H0Z" fill="#4fcf8f"/><path d="M0 330 Q120 300 230 326 T358 318 V392 H0Z" fill="#23c483"/></svg>
        <div class="bubble">${bubble}</div>
        <div class="petbox">${petSvg(v.pet_stage, sleepy)}</div>
        <div class="grow"><div><b>${codeHtml("pet_stage", String(v.pet_stage))} Lv.${score.level}</b><small>${v.xp} / ${score.level_next} 宝石升级</small></div><i><b style="width:${growPct}%"></b></i></div>
      </section>
      <div class="pad"><button class="c-cta" data-act="game">${icon("game", 24)}开始刷牙 · 打糖糖怪</button></div>
      <div class="pad tiles">${tiles}</div>
      ${next ? `<section class="sec"><h3>下次看牙医</h3><div class="card">${appointmentRow(next, ctx, false)}</div></section>` : ""}
      <section class="sec"><h3>健康力 <small>${score.total} 分</small></h3><div class="card c-score"><b>${score.total}</b><span>糖糖怪已打败 ${v.bugs} 只</span></div></section>`;
  },
  care(ctx) {
    const v = ctx.v;
    return `<section class="sec"><h3>今天闯关<small>全部完成连胜 +1</small></h3><div class="card">${questList(v, false)}</div></section>
      <section class="sec"><h3>本周大关</h3><div class="card">${questList(v, true)}</div></section>
      ${toothMapSection(v, { title: "牙宝地图", note: "红点是糖糖怪住的地方，点一下看看" })}
      <section class="sec"><h3>家长记录</h3><div class="card">${habitList(v, ["brush", "floss", "water", "sugar", "late_snack"])}</div></section>
      <section class="sec"><h3>勇士徽章</h3><div class="badges">${badgeGrid(v)}</div></section>`;
  },
};
