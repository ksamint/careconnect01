// The person's own page: health status first, then each care project with its doctors.

import { api } from "./api.ts"
import { h, toast } from "./dom.ts"
import { THEMES, THEME_ORDER, homeModel } from "../../miniapp/miniprogram/lib/view.ts"
import { mascotUri } from "../../miniapp/miniprogram/lib/mascot.ts"
import { mascotColors } from "../../miniapp/miniprogram/lib/view.ts"
import type { HomeView, Theme } from "../../miniapp/miniprogram/lib/types.ts"

export function applyTheme(theme: Theme): void {
  const t = THEMES[theme] ?? THEMES.peach
  const s = document.documentElement.style
  s.setProperty("--bg", t.bg)
  s.setProperty("--card", t.card)
  s.setProperty("--ink", t.ink)
  s.setProperty("--sub", t.sub)
  s.setProperty("--line", t.line)
  s.setProperty("--accent", t.accent)
  s.setProperty("--on-accent", t.onAccent)
  s.setProperty("--soft", t.soft)
  s.setProperty("--body", t.body)
  s.setProperty("--body-soft", t.bodySoft)
  s.setProperty("--r", `${t.radius}px`)
  s.setProperty("--rbtn", `${t.buttonRadius}px`)
  s.setProperty("--fs", `${Math.round(t.font / 1.875)}px`)
  document.documentElement.dataset.theme = theme
}

export function homePage(home: HomeView, reload: () => void): HTMLElement {
  applyTheme(home.theme)
  const d = new Date()
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  const m = homeModel(home, d.getHours(), today)
  const themeSwitch = h("div", { class: "themes", role: "radiogroup", "aria-label": "主题" },
    THEME_ORDER.map(t => h("button", {
      class: `chip ${t === home.theme ? "on" : ""}`, role: "radio", "aria-checked": t === home.theme ? "true" : "false",
      on: { click: async () => { try { await api.setTheme(t); reload() } catch (e) { toast(e instanceof Error ? e.message : "保存失败") } } },
    }, THEMES[t].label)),
  )
  return h("main", { class: "page home" },
    h("section", { class: "hero card" },
      h("div", { class: "row between" },
        h("div", { class: "row" },
          h("img", { class: "mascot", src: mascotUri(mascotColors(home.theme), m.face), alt: "小暖", width: 88, height: 88 }),
          h("div", null, h("p", { class: "muted" }, m.greeting), h("h1", null, m.name))),
        themeSwitch,
      ),
      m.persons.length > 1
        ? h("nav", { class: "persons" }, m.persons.map(p => h("a", { href: `#/home?person=${encodeURIComponent(p.id)}`, class: `chip ${p.active ? "on" : ""}` }, p.name)))
        : null,
      m.needsProfile
        ? h("p", { class: "notice warn" }, "请先在小程序「我的」中完善个人资料，机构才能为你建档。")
        : null,
      h("div", { class: `status tone-${m.level.tone}` },
        h("span", { class: "pill" }, m.level.label),
        h("p", { class: "headline" }, m.headline),
      ),
      m.readings.length
        ? h("div", { class: "readings" }, m.readings.map(r => h("div", { class: `reading tone-${r.tone}` },
            h("span", { class: "muted small" }, r.name), h("strong", null, r.value), h("span", { class: "pill" }, r.text))))
        : h("p", { class: "muted small" }, "还没有记录。可以在小程序里登记今天的血压、体重等。"),
    ),
    h("h2", null, "我的健康服务"),
    m.care.length === 0 && m.pending.length === 0
      ? h("p", { class: "card muted" }, "还没有建档。收到医生的邀请卡或扫描机构二维码后，在小程序中提交资料，机构确认后会出现在这里。")
      : null,
    h("div", { class: "grid" },
      m.care.map(c => h("article", { class: "card care" },
        h("header", { class: "row between" },
          h("div", null, h("p", { class: "muted small" }, `${c.icon} ${c.careLineLabel}`), h("h3", null, c.title), h("p", { class: "muted" }, c.place)),
          h("span", { class: "mono small" }, c.recordNo),
        ),
        c.action
          ? h("p", { class: `notice tone-${c.action.tone}` }, c.action.label, c.action.open ? " · 请在小程序中填写" : "")
          : null,
        c.next ? h("p", { class: "next-visit" }, `📅 ${c.next.away} ${c.next.when} · ${c.next.kind}${c.next.who ? ` · ${c.next.who}` : ""}`) : null,
        h("a", { class: "btn small", href: `#/book/${encodeURIComponent(c.recordId)}` }, c.next ? "改约或再约" : "预约"),
        h("ul", { class: "doctors" }, c.doctors.map(d => h("li", null,
          h("span", { class: "avatar", "aria-hidden": "true" }, d.name.slice(0, 1)),
          h("span", null, h("strong", null, d.name), " ", h("span", { class: "muted" }, [d.title, d.specialty].filter(Boolean).join(" · "))),
          d.primary ? h("span", { class: "pill" }, "责任医生") : null,
        ))),
      )),
      m.pending.map(p => h("article", { class: "card care pending" },
        h("p", { class: "muted small" }, "⏳ 等待建档"),
        h("h3", null, p.title),
        h("p", { class: "muted" }, `${p.place} · ${p.since} 提交，等待机构确认`),
      )),
    ),
  )
}
