// App shell: state, tabs, sheet, toast, data-act event delegation, 3D mouth,
// brushing game, theme switching and the desktop side panel.
import { codes, code, codeName, registry, seed } from "./core/ontology.ts";
import type { Api, Catalog, OpName, Slot, View } from "./core/types.ts";
import { formatDay, parseDay } from "./core/days.ts";
import { connectApi } from "./core/api.ts";
import { esc, codeHtml, errorText, stateRgb } from "./core/format.ts";
import { icon } from "./ui/icons.ts";
import { toothName } from "./dental/fdi.ts";
import { mouthModels } from "./dental/models.ts";
import { MouthView } from "./dental/mouth.ts";
import type { Marker } from "./dental/viewer.ts";
import { attrValue } from "./themes/shared.ts";
import {
  bloom,
  bookingConfirm,
  bookingFlow,
  defaultBookIntro,
  meTab,
  newBooking,
  petSvg,
  themes,
} from "./themes/index.ts";
import type { BookingState, DayAvailability, RenderContext } from "./themes/types.ts";
import {
  careLineSwitcher,
  externalSheet,
  generalCare,
  healthOverview,
  siteSheet,
  vitalSheet,
  type GeneralContext,
} from "./general/ui.ts";
import "./general/general.css";

const TABS = ["home", "care", "book", "me"] as const;
type Tab = (typeof TABS)[number];
const isTab = (s: string): s is Tab => (TABS as readonly string[]).includes(s);

interface AppState {
  api: Api | null;
  /** The person using the app (whose view is shown). */
  actor: string;
  tab: Tab;
  v: View | null;
  catalog: Catalog | null;
  bk: BookingState;
  /** Before/after slider position, percent. */
  split: number;
  /** Selected tooth marker id (`t<fdi>`). */
  sel: string;
  /** Person whose mouth scene is mounted. */
  scenePerson: string;
  /** Care line shown in the care tab. */
  line: string;
  /** Selected body site on the general-health map. */
  site: string;
}

const ACTOR_KEY = "careconnect.actor";
const holder = seed.account.holder;

const state: AppState = {
  api: null,
  actor: holder,
  tab: "home",
  v: null,
  catalog: null,
  bk: newBooking(holder),
  split: 55,
  sel: "",
  scenePerson: "",
  line: "dental",
  site: "",
};

const mouth = new MouthView();
let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** Tab rendered last into #app; scroll is kept when it does not change. */
let renderedTab: Tab | undefined;
/** Hit handler of the running brushing game. */
let bugHandler: ((bug: HTMLElement) => Promise<void>) | null = null;

// ---- DOM helpers ----------------------------------------------------------

function $<T extends Element = HTMLElement>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`${sel} not found`);
  return el;
}

const $maybe = <T extends Element = HTMLElement>(sel: string): T | null => document.querySelector<T>(sel);

function requireApi(): Api {
  if (!state.api) throw new Error("api not connected");
  return state.api;
}

function requireView(): View {
  if (!state.v) throw new Error("view not loaded");
  return state.v;
}

// ---- render context ---------------------------------------------------------

/** Render context over the current view and catalog (`It()`). */
function context(): RenderContext {
  const v = state.v;
  const catalog = state.catalog;
  const requireCatalog = (): Catalog => {
    if (!state.catalog) throw new Error("catalog not loaded");
    return state.catalog;
  };
  const member = (id: string) => requireView().family.find((m) => m.id === id);
  return {
    get v(): View {
      if (!v) throw new Error("view not loaded");
      return v;
    },
    get catalog(): Catalog {
      if (!catalog) throw new Error("catalog not loaded");
      return catalog;
    },
    doctorName: (id) => requireCatalog().doctors.find((d) => d.id === id)?.name.zh ?? id,
    clinicName: (id) => requireCatalog().clinics.find((c) => c.id === id)?.name.zh ?? id,
    personName: (id) => member(id)?.name.zh ?? id,
  };
}

/** Context for the theme-agnostic general-health sections. */
function generalContext(): GeneralContext {
  const v = requireView();
  return {
    health: v.health,
    personName: v.person.name.zh,
    doctorName: context().doctorName,
    big: v.person.theme === "almanac",
  };
}

/** Care line shown in the care tab, falling back to dental when not enrolled. */
function currentLine(v: View): string {
  return v.health.care_lines.some((l) => l.id === state.line && l.enrolled && !l.external) ? state.line : "dental";
}

// ---- backend ------------------------------------------------------------------

/** Call an op; on error show it as a toast and return null. */
async function call<T>(op: OpName, args: Record<string, unknown>): Promise<T | null> {
  const r = await requireApi().call<T>(op, args);
  if (r.ok) return r.data;
  toast(errorText(r.error));
  return null;
}

async function loadView(): Promise<void> {
  const v = await call<View>("view", { person: state.actor });
  if (v) state.v = v;
}

async function refresh(): Promise<void> {
  await loadView();
  render();
}

/** Time slots of the chosen doctor and date. */
async function loadSlots(): Promise<void> {
  const bk = state.bk;
  bk.slots = null;
  const slots = await call<Slot[]>("slots", {
    service: bk.service,
    clinic: bk.clinic,
    doctor: bk.doctor,
    date: bk.date,
  });
  if (slots) bk.slots = slots;
}

/** Availability of the next 20 days, for the almanac calendar. */
async function loadDays(): Promise<void> {
  const bk = state.bk;
  const today = parseDay(requireView().today) ?? 0;
  const days: Record<string, DayAvailability> = {};
  for (let i = 1; i <= 20; i++) {
    const date = formatDay(today + i);
    const r = await requireApi().call<Slot[]>("slots", {
      service: bk.service,
      clinic: bk.clinic,
      doctor: bk.doctor,
      date,
    });
    days[date] = r.ok && r.data.length ? (r.data.some((s) => s.free) ? "free" : "full") : "closed";
  }
  bk.days = days;
}

// ---- toast and sheet --------------------------------------------------------------

function toast(html: string): void {
  const el = $("#toast");
  el.innerHTML = html;
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("on"), 2600);
}

function openSheet(html: string): void {
  $("#sheet .body").innerHTML = html;
  $("#sheet").classList.add("on");
}

const closeSheet = (): void => $("#sheet").classList.remove("on");

// ---- 3D mouth -------------------------------------------------------------------

/** Markers of findings that need attention; the selected one drawn dark. */
function toothMarkers(selected: string): Marker[] {
  const v = state.v;
  if (!v) return [];
  const states = codes("tooth_state");
  return v.chart.findings
    .filter((f) => f.state !== states[0].id && f.state !== states[states.length - 1].id)
    .flatMap((f): Marker[] => {
      const id = `t${f.fdi}`;
      const anchor = mouthModels[v.person.id]?.anchors?.find((a) => a.name === id);
      return anchor
        ? [{ id, position: anchor.position, group: anchor.group, color: selected === id ? [20, 20, 20] : stateRgb(f.state) }]
        : [];
    });
}

/** Put the mouth viewer into #mouthSlot, remounting when the person changed. */
function mountMouth(): void {
  const slot = $maybe("#mouthSlot");
  if (!slot) return;
  slot.append(mouth.el);
  const person = requireView().person.id;
  if (state.scenePerson !== person || !mouth.el.isConnected) {
    state.scenePerson = person;
    mouth.mount({
      scene: mouthModels[person],
      markers: toothMarkers,
      onSelect: (id) => showTooth(Number(id.slice(1))),
    });
  } else {
    mouth.refresh();
  }
  requestAnimationFrame(() => mouth.refresh());
}

/** Select a tooth and show its finding in the sheet. */
function showTooth(fdi: number): void {
  const v = requireView();
  const finding = v.chart.findings.find((f) => f.fdi === fdi);
  state.sel = `t${fdi}`;
  mouth.select(state.sel);
  if (!finding) {
    toast(`${esc(toothName(fdi))} · 健康`);
    return;
  }
  openSheet(`<h3>${esc(toothName(fdi))} <small>FDI ${fdi}</small></h3>
    <p class="big">${esc(finding.note.zh)}</p>
    <dl class="kv"><dt>状态</dt><dd><span class="dot" style="--c:rgb(${stateRgb(finding.state).join(",")})"></span>${codeHtml("tooth_state", finding.state)}</dd>
    <dt>记录</dt><dd>${esc(context().doctorName(finding.recorded_by))} 医生 · ${finding.months_ago} 个月前</dd>
    <dt>诊所原始标签</dt><dd>${esc(finding.source_label)}</dd>
    <dt>映射</dt><dd>${esc(finding.mapping.predicate)} · 置信度 ${finding.mapping.confidence} · 本体 ${esc(finding.mapping.registry_version)}</dd></dl>
    ${finding.state === codes("tooth_state")[2].id ? '<button class="btn wide" data-act="tab" data-id="book">预约处理</button>' : ""}`);
}

// ---- render -----------------------------------------------------------------------

function render(): void {
  const v = requireView();
  const themeId = v.person.theme;
  const theme = themes[themeId];
  const tabNames = attrValue<string[]>(code("theme", themeId), "tabs");
  const app = $("#app");
  app.dataset.theme = themeId;
  document.documentElement.dataset.theme = themeId;
  const ctx = context();
  let body = "";
  if (state.tab === "home") body = `${theme.home(ctx)}${healthOverview(generalContext())}`;
  else if (state.tab === "care") {
    const line = currentLine(v);
    body = `<header class="pg"><h2>${esc(tabNames[1])}</h2></header>${careLineSwitcher(v.health, line)}${
      line === "general" ? generalCare(generalContext(), state.site) : theme.care(ctx, { split: state.split })
    }`;
  }
  else if (state.tab === "book")
    body = `<header class="pg"><h2>${esc(tabNames[2])}</h2></header>${theme.bookIntro ? theme.bookIntro(ctx) : defaultBookIntro(ctx)}${bookingFlow(ctx, state.bk, themeId === "almanac" ? "calendar" : "strip")}`;
  else body = `<header class="pg"><h2>${esc(tabNames[3])}</h2></header>${meTab(ctx, requireApi().mode)}`;
  const scroll = $maybe("#screen")?.scrollTop ?? 0;
  const sameTab = state.tab === renderedTab;
  app.innerHTML = `<main id="screen" class="screen t-${state.tab}">${body}<div class="spacer"></div></main>
    <nav class="tabs" role="tablist">${TABS.map((t, i) => `<button role="tab" data-act="tab" data-id="${t}" aria-selected="${state.tab === t}">${icon(theme.icons[i], themeId === "almanac" ? 28 : 22)}<span>${esc(tabNames[i])}</span></button>`).join("")}</nav>`;
  renderedTab = state.tab;
  if (sameTab) $("#screen").scrollTop = scroll;
  mountMouth();
  renderSide();
}

/** Desktop side panel: family switcher and backend info. */
function renderSide(): void {
  const side = $maybe("#side");
  if (!side) return;
  side.innerHTML = `<h2>CareConnect 健康门户</h2><p>一个家庭账户，四个人群主题，多条护理线（口腔 · 全身健康 · 肿瘤随访 ePRO）共用一份本体和一个后端。点家人切换用户；在“我的”里换主题。</p>
    <div class="who">${requireView().family.map((m) => `<button data-act="actor" data-id="${m.id}" aria-pressed="${m.id === state.actor}"><span class="av">${esc(m.initial)}</span><span><b>${esc(m.name.zh)}</b><small>${codeHtml("segment", m.segment)} · ${codeHtml("theme", m.theme)}</small></span></button>`).join("")}</div>
    <dl><dt>本体</dt><dd>careconnect ${esc(registry.version)}</dd><dt>护理线</dt><dd>${requireView().health.care_lines.map((l) => esc(codeName("care_line", l.id))).join(" · ")}</dd><dt>后端</dt><dd>${requireApi().mode === "server" ? "Rust · axum · POST /api/op" : "页内后端（与 Rust 契约一致）"}</dd><dt>3D</dt><dd>Sculta → GLB → wxmini_adapt</dd></dl>`;
}

// ---- brushing game and check-in code ------------------------------------------------

function startGame(): void {
  let hits = 0;
  const bugs = Array.from(
    { length: 8 },
    (_, i) =>
      `<button class="bug" data-act="bug" style="left:${12 + (i % 4) * 22}%;top:${22 + Math.floor(i / 4) * 30 + (i % 2) * 8}%">${icon("bug", 34)}</button>`,
  ).join("");
  openSheet(
    `<h3>打糖糖怪！<small>点掉所有糖糖怪</small></h3><div class="arena">${petSvg("buddy", false, 90)}${bugs}</div><p class="hint" id="gameHint">还剩 8 只</p>`,
  );
  bugHandler = async (bug) => {
    bug.remove();
    hits++;
    const hint = $maybe("#gameHint");
    if (hint) hint.textContent = hits < 8 ? `还剩 ${8 - hits} 只` : "全部打败！";
    if (hits === 8) {
      await call("add_bugs", { person: state.actor, n: 8 });
      const quest = requireView().quests.find((q) => !q.weekly && !q.done);
      if (quest) await call("toggle_quest", { person: state.actor, quest: quest.id });
      setTimeout(async () => {
        closeSheet();
        await refresh();
        toast("打败 8 只糖糖怪，牙宝变强了！");
      }, 500);
    }
  };
}

/** Deterministic QR-like check-in code for an appointment id. */
function qrSvg(seedText: string): string {
  let h = 2166136261;
  for (const ch of seedText) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const cells: string[] = [];
  for (let y = 0; y < 21; y++)
    for (let x = 0; x < 21; x++) {
      const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
      const on = finder
        ? x % 14 === 0 ||
          x % 14 === 6 ||
          y % 14 === 0 ||
          y % 14 === 6 ||
          (x % 14 >= 2 && x % 14 <= 4 && y % 14 >= 2 && y % 14 <= 4)
        : ((h = Math.imul(h ^ (x * 31 + y), 2654435761) >>> 0) & 1) === 1;
      if (on) cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
    }
  return `<svg viewBox="-1 -1 23 23" width="200" height="200" class="qr" aria-label="签到码"><rect x="-1" y="-1" width="23" height="23" fill="#fff"/><g fill="#111">${cells.join("")}</g></svg>`;
}

// ---- events -------------------------------------------------------------------------

async function onClick(event: MouseEvent): Promise<void> {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const el = target.closest("[data-act]");
  // SVG targets too: body-map sites are <g data-act="site">.
  if (!(el instanceof HTMLElement || el instanceof SVGElement) || el.tagName === "SELECT") return;
  const act = el.dataset.act;
  const id = el.dataset.id ?? "";
  const ctx = context();
  switch (act) {
    case "tab": {
      closeSheet();
      if (!isTab(id)) break;
      state.tab = id;
      if (id === "book") {
        const v = requireView();
        state.bk = newBooking(v.can_book_for.includes(state.actor) ? state.actor : v.can_book_for[0]);
      }
      render();
      $("#screen").scrollTop = 0;
      break;
    }
    case "quest":
      if (await call("toggle_quest", { person: state.actor, quest: id })) await refresh();
      break;
    case "habit":
      if (await call("adjust_habit", { person: state.actor, habit: id, delta: Number(el.dataset.d) })) await refresh();
      break;
    case "tooth":
      showTooth(Number(id));
      break;
    case "pickstate": {
      const finding = requireView().chart.findings.find((f) => f.state === id);
      if (finding) showTooth(finding.fdi);
      else toast(`${codeHtml("tooth_state", id)}`);
      break;
    }
    case "game":
      startGame();
      break;
    case "bug":
      if (el instanceof HTMLElement) void bugHandler?.(el);
      break;
    case "shade": {
      const shade = $<HTMLSelectElement>("#shadeSel").value;
      if (await call("log_shade", { person: state.actor, shade })) {
        await refresh();
        toast(`已记录本周色阶 ${esc(codeName("shade", shade))}`);
      }
      break;
    }
    case "share":
      openSheet(`${bloom.shareCard(requireView())}<p class="hint">演示：长按图片可保存，分享到小红书或朋友圈。</p>`);
      break;
    case "talk":
      toast("演示：按住说话，松开发送给医生助理");
      break;
    case "voice":
      toast("演示：播放语音留言");
      break;
    case "checkin":
      openSheet(`<h3>到店签到码</h3><div class="center">${qrSvg(id)}</div><p class="hint center">到前台出示，或在门口扫码签到</p>`);
      break;
    case "cancel": {
      if (!confirm("确定取消这个预约吗？")) break;
      if (await call("cancel", { actor: state.actor, id })) {
        await refresh();
        toast("已取消预约");
      }
      break;
    }
    case "theme": {
      if (await call("set_theme", { person: state.actor, theme: id, chosen_by: state.actor })) {
        await refresh();
        toast(`已换成“${esc(codeName("theme", id))}”`);
      }
      break;
    }
    case "actor": {
      state.actor = id;
      try {
        localStorage.setItem(ACTOR_KEY, id);
      } catch {
        // storage unavailable (private mode, sandboxed frame)
      }
      state.tab = "home";
      closeSheet();
      await refresh();
      $("#screen").scrollTop = 0;
      toast(`已切换到 ${esc(ctx.personName(id))}`);
      break;
    }
    case "reset":
      if (confirm("重置所有演示数据？")) {
        await requireApi().reset();
        await refresh();
        toast("已重置");
      }
      break;
    case "bk-who":
      state.bk = newBooking(id);
      render();
      break;
    case "bk-svc":
      Object.assign(state.bk, { service: id, clinic: "", doctor: "", date: "", time: "", slots: null, days: null } satisfies Partial<BookingState>);
      render();
      break;
    case "bk-clinic":
      Object.assign(state.bk, { clinic: id, doctor: "", date: "", time: "", slots: null, days: null } satisfies Partial<BookingState>);
      render();
      break;
    case "bk-doc":
      Object.assign(state.bk, { doctor: id, date: "", time: "", slots: null, days: null } satisfies Partial<BookingState>);
      if (requireView().person.theme === "almanac") await loadDays();
      render();
      break;
    case "bk-date":
      Object.assign(state.bk, { date: id, time: "" } satisfies Partial<BookingState>);
      await loadSlots();
      render();
      break;
    case "bk-time":
      state.bk.time = id;
      render();
      break;
    case "bk-confirm":
      openSheet(bookingConfirm(ctx, state.bk));
      break;
    case "bk-done": {
      const bk = state.bk;
      const booked = await call("book", {
        actor: state.actor,
        person: bk.who,
        service: bk.service,
        clinic: bk.clinic,
        doctor: bk.doctor,
        date: bk.date,
        time: bk.time,
        accompanied_by: bk.who !== state.actor ? state.actor : undefined,
      });
      closeSheet();
      if (booked) {
        await loadView();
        state.bk = newBooking(state.bk.who);
        render();
        $("#screen").scrollTop = 0;
        toast(`预约成功 · ${esc(ctx.personName(bk.who))} ${bk.date.slice(5)} ${bk.time}`);
      } else if (bk.date) {
        await loadSlots();
        render();
      }
      break;
    }
    case "line":
      closeSheet();
      state.line = id;
      state.tab = "care";
      render();
      $("#screen").scrollTop = 0;
      break;
    case "med": {
      const v = await call<View>("toggle_med", { actor: state.actor, person: state.actor, med: id });
      if (v) {
        state.v = v;
        const med = v.health.general.meds.find((m) => m.id === id);
        render();
        if (med) toast(med.taken ? `已服用 · ${esc(med.name.zh)}` : `已撤销 · ${esc(med.name.zh)}`);
      }
      break;
    }
    case "vital":
      openSheet(vitalSheet(generalContext(), id));
      break;
    case "site":
      state.site = id;
      render();
      openSheet(siteSheet(generalContext(), id));
      break;
    case "external": {
      const line = requireView().health.care_lines.find((l) => l.id === id);
      openSheet(externalSheet(id, line?.enrolled ?? false));
      break;
    }
    case "close":
      closeSheet();
      break;
  }
}

/** Vital reading form in the sheet: one log_vital per filled field. */
async function onSubmit(event: SubmitEvent): Promise<void> {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.dataset.form !== "vital") return;
  event.preventDefault();
  let latest: View | null = null;
  for (const input of Array.from(form.querySelectorAll<HTMLInputElement>("input[name]"))) {
    if (input.value.trim() === "") continue;
    const v = await call<View>("log_vital", { person: state.actor, vital: input.name, value: Number(input.value) });
    if (!v) return;
    latest = v;
  }
  if (!latest) return;
  state.v = latest;
  closeSheet();
  render();
  toast("已记录今天的读数");
}

/** Theme picker for a family member (the only `change` with a data-act). */
async function onChange(event: Event): Promise<void> {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement) || target.dataset.act !== "theme-for") return;
  const person = target.dataset.id;
  if (await call("set_theme", { person, theme: target.value, chosen_by: state.actor })) {
    await refresh();
    toast(`已为 ${esc(context().personName(person ?? ""))} 换成“${esc(codeName("theme", target.value))}”`);
  } else {
    render();
  }
}

/** Before/after slider: move the overlay without re-rendering. */
function onInput(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || target.id !== "baSplit") return;
  state.split = Number(target.value);
  const after = $maybe(".ba-r");
  const divider = $maybe(".ba i");
  if (after) after.style.width = `${state.split}%`;
  if (divider) divider.style.left = `${state.split}%`;
}

// ---- start ----------------------------------------------------------------------------

export async function startApp(): Promise<void> {
  try {
    const saved = localStorage.getItem(ACTOR_KEY);
    if (saved && seed.people.some((p) => p.id === saved)) state.actor = saved;
  } catch {
    // storage unavailable
  }
  document.addEventListener("click", (e) => void onClick(e));
  document.addEventListener("change", (e) => void onChange(e));
  document.addEventListener("input", onInput);
  document.addEventListener("submit", (e) => void onSubmit(e));
  $("#sheet").addEventListener("click", (e) => {
    if (e.target === $("#sheet")) closeSheet();
  });

  const api = await connectApi();
  state.api = api;
  const catalog = await api.call<Catalog>("catalog", {});
  state.catalog = catalog.ok ? catalog.data : null;
  await refresh();
  const params = new URLSearchParams(location.search);
  const person = params.get("person");
  const tab = params.get("tab");
  if (person && person !== state.actor) {
    state.actor = person;
    await refresh();
  }
  if (tab && isTab(tab)) {
    state.tab = tab;
    if (tab === "book") state.bk = newBooking(state.actor);
    render();
  }
}
