// Booking flow: who → service → clinic → doctor → date → time → confirm.
import { codes, code } from "../core/ontology.ts";
import type { Code, Doctor } from "../core/ontology.ts";
import { formatDay, isoWeekday, parseDay } from "../core/days.ts";
import { esc, codeHtml, fmtMonthDay, fmtWeekday } from "../core/format.ts";
import { icon } from "../ui/icons.ts";
import { attrValue } from "./shared.ts";
import type { BookingState, DatePicker, RenderContext } from "./types.ts";

/** A fresh booking for `who` (`y2`). */
export const newBooking = (who: string): BookingState => ({
  who,
  service: "",
  clinic: "",
  doctor: "",
  date: "",
  time: "",
  slots: null,
  days: null,
});

/** Day number of a date string; null dates count as day 0, as in JS arithmetic. */
const dayNumber = (date: string): number => parseDay(date) ?? 0;

/** Segment of the person being booked for (`g5`). */
function segmentOf(ctx: RenderContext, who: string): string {
  return ctx.v.family.find((m) => m.id === who)?.segment ?? ctx.v.person.segment;
}

/** Services offered to a segment (`F5`). */
function servicesFor(segment: string): Code[] {
  return codes("service").filter((s) => attrValue<string[]>(s, "segments").includes(segment));
}

/** Doctors at a clinic who offer a service (`k5`). */
function doctorsFor(ctx: RenderContext, clinic: string, service: string): Doctor[] {
  return ctx.catalog.doctors.filter(
    (d) => d.clinics.includes(clinic) && (ctx.catalog.doctor_services[d.id] ?? []).includes(service),
  );
}

/** The `count` days after `today` (`D5`). */
function nextDays(today: string, count: number): string[] {
  const start = dayNumber(today);
  return Array.from({ length: count }, (_, i) => formatDay(start + i + 1));
}

/** Price of a service in yuan; 0 means free. */
const priceOf = (service: Code): number => Number(attrValue<unknown>(service, "price"));

/** The booking steps and the confirm dock (`Bn`). */
export function bookingFlow(ctx: RenderContext, bk: BookingState, picker: DatePicker): string {
  const v = ctx.v;
  const segment = segmentOf(ctx, bk.who);
  const services = servicesFor(segment);
  const clinics = ctx.catalog.clinics.filter(
    (c) =>
      !bk.service ||
      ctx.catalog.doctors.some(
        (d) => d.clinics.includes(c.id) && (ctx.catalog.doctor_services[d.id] ?? []).includes(bk.service),
      ),
  );
  const doctors = bk.clinic && bk.service ? doctorsFor(ctx, bk.clinic, bk.service) : [];
  const step = (n: number, title: string, body: string, shown = true) =>
    shown ? `<section class="sec bk"><h3><span class="n">${n}</span>${title}</h3>${body}</section>` : "";
  const option = (act: string, id: string, pressed: boolean, title: string, sub: string, trailing = "") =>
    `<button class="opt" data-act="${act}" data-id="${esc(id)}" aria-pressed="${pressed}"><span><b>${title}</b><small>${sub}</small></span>${trailing}</button>`;

  let dates = "";
  if (bk.doctor) {
    if (picker === "calendar") {
      const today = dayNumber(v.today);
      const monday = today - (isoWeekday(today) - 1);
      const cells = Array.from({ length: 21 }, (_, i) => monday + i)
        .map((n) => {
          const date = formatDay(n);
          const dom = Number(date.slice(8));
          const status = n < today + 1 ? "past" : (bk.days?.[date] ?? "…");
          const label =
            n === today
              ? "今天"
              : status === "past"
                ? ""
                : status === "free"
                  ? "有号"
                  : status === "full"
                    ? "满"
                    : status === "closed"
                      ? "休息"
                      : "…";
          const picked = bk.date === date;
          return status === "free"
            ? `<button class="cal ${picked ? "on" : "free"}" data-act="bk-date" data-id="${date}" aria-pressed="${picked}"><b>${dom}</b><small>${label}</small></button>`
            : `<span class="cal ${n === today ? "today" : status}"><b>${dom}</b><small>${label}</small></span>`;
        })
        .join("");
      dates = `<div class="calh">${["一", "二", "三", "四", "五", "六", "日"].map((d) => `<span>${d}</span>`).join("")}</div><div class="calg">${cells}</div><p class="hint">有号的格子，点一下就选</p>`;
    } else {
      dates = `<div class="dates">${nextDays(v.today, 14)
        .map(
          (d) =>
            `<button data-act="bk-date" data-id="${d}" aria-pressed="${bk.date === d}"><small>周${fmtWeekday(d)}</small><b>${Number(d.slice(8))}</b><small>${Number(d.slice(5, 7))}月</small></button>`,
        )
        .join("")}</div>`;
    }
  }

  const times = bk.slots
    ? bk.slots.length
      ? `<div class="slots">${bk.slots.map((s) => `<button class="${s.lunch ? "lunch" : ""}" data-act="bk-time" data-id="${s.time}" ${s.free ? "" : "disabled"} aria-pressed="${bk.time === s.time}">${s.time}</button>`).join("")}</div><p class="hint">圆点是午休时段 · 灰色已约满</p>`
      : '<p class="hint">这天休息，换一天吧</p>'
    : "";
  const service = bk.service ? code("service", bk.service) : null;
  const complete = bk.service && bk.clinic && bk.doctor && bk.date && bk.time;
  return `${step(1, "给谁约", `<div class="who">${v.can_book_for.map((p) => `<button data-act="bk-who" data-id="${p}" aria-pressed="${bk.who === p}">${esc(ctx.personName(p))}</button>`).join("")}</div>${v.can_book_for.length < v.family.length ? '<p class="hint">其他家人需要先授权给你才能代约</p>' : ""}`)}
    ${step(2, "选服务", `<div class="opts">${services.map((s) => option("bk-svc", s.id, bk.service === s.id, esc(s.names.zh), `${attrValue<number>(s, "minutes")} 分钟 · ${codeHtml("service_category", String(attrValue<unknown>(s, "category")))}`, `<em>${priceOf(s) ? `¥${attrValue<number>(s, "price")}` : "免费"}</em>`)).join("")}</div>`)}
    ${step(3, "选门店", `<div class="opts">${clinics.map((c) => option("bk-clinic", c.id, bk.clinic === c.id, esc(c.name.zh), esc(c.note.zh), icon("pin", 20))).join("")}</div>`, !!bk.service)}
    ${step(4, "选医生", `<div class="opts">${doctors.map((d) => option("bk-doc", d.id, bk.doctor === d.id, `${esc(d.name.zh)} 医生`, `${esc(d.field.zh)} · 从业 ${d.years} 年${d.sex === "female" ? " · 女医生" : ""}`, icon("user", 20))).join("")}</div>`, !!bk.clinic)}
    ${step(5, "选日期", dates, !!bk.doctor)}
    ${step(6, `选时间${bk.date ? ` · ${fmtMonthDay(bk.date)} 周${fmtWeekday(bk.date)}` : ""}`, times, !!bk.date)}
    <div class="dock"><button class="btn wide" data-act="bk-confirm" ${complete ? "" : "disabled"}>${complete && service ? `确认预约 · ${priceOf(service) ? `¥${attrValue<number>(service, "price")}` : "免费"}` : "选完以上步骤即可预约"}</button></div>`;
}

/** Confirmation sheet of a complete booking (`bn`). */
export function bookingConfirm(ctx: RenderContext, bk: BookingState): string {
  const service = code("service", bk.service);
  const clinic = ctx.catalog.clinics.find((c) => c.id === bk.clinic);
  if (!clinic) throw new Error(`clinic ${bk.clinic} not in catalog`);
  return `<h3>确认预约</h3><dl class="kv"><dt>就诊人</dt><dd>${esc(ctx.personName(bk.who))}</dd><dt>服务</dt><dd>${esc(service.names.zh)} · ${attrValue<number>(service, "minutes")} 分钟</dd>
    <dt>医生</dt><dd>${esc(ctx.doctorName(bk.doctor))}</dd><dt>门店</dt><dd>${esc(clinic.name.zh)} · ${esc(clinic.note.zh)}</dd><dt>时间</dt><dd>${fmtMonthDay(bk.date)} 周${fmtWeekday(bk.date)} ${bk.time}</dd>
    <dt>费用</dt><dd>${priceOf(service) ? `¥${attrValue<number>(service, "price")}，到店支付` : "免费"}</dd>${bk.who !== ctx.v.person.id ? `<dt>陪同</dt><dd>${esc(ctx.v.person.name.zh)}</dd>` : ""}</dl>
    <p class="hint">演示：不会真的提交或收费。</p><button class="btn wide" data-act="bk-done">${icon("check", 18)}确认</button>`;
}

/** Booked appointments, for themes without their own book intro (`C5`). */
export function defaultBookIntro(ctx: RenderContext): string {
  const appts = ctx.v.appointments;
  return appts.length
    ? `<section class="sec"><h3>已预约</h3><div class="card">${appts.map((a) => `<div class="appt"><div class="ad"><b>${Number(a.date.slice(8))}</b><small>${Number(a.date.slice(5, 7))}月</small></div><div><b>${codeHtml("service", a.service)}</b><small>${esc(a.time)} · ${esc(ctx.clinicName(a.clinic))} · ${esc(ctx.doctorName(a.doctor))} 医生</small><span class="acts"><button class="btn sm ghost" data-act="checkin" data-id="${a.id}">签到码</button><button class="btn sm ghost" data-act="cancel" data-id="${a.id}">取消</button></span></div></div>`).join("")}</div></section>`
    : "";
}
