// Sign-in page. Patients scan a QR code with the mini-program; staff can also use a
// username and password. A development sign-in appears only when the server enables it.

import { encode } from "uqr"
import { ApiFailure, api, keep } from "./api.ts"
import { append, h, svg, toast } from "./dom.ts"
import { qrPath, secondsLeft, ticketText } from "./model.ts"
import type { Health } from "./api.ts"
import type { Session } from "../../miniapp/miniprogram/lib/types.ts"

const DEV_ACCOUNTS: { code: string; label: string }[] = [
  { code: "admin_cy", label: "朝阳医院本院 · 机构管理员" },
  { code: "doctor_he", label: "朝阳医院本院 · 何蔚（生殖医学中心）" },
  { code: "admin_cyy", label: "朝阳医院常营院区 · 机构管理员" },
  { code: "nurse_xu", label: "朝阳医院常营院区 · 许宁（肿瘤内科）" },
  { code: "research_c194", label: "朝阳医院常营院区 · 研究人员（只读）" },
  { code: "admin_gm", label: "冠美口腔 · 机构管理员" },
  { code: "doctor_lin", label: "冠美口腔 · 林知远" },
  { code: "zhao_demo", label: "演示患者 · 赵晴" },
  { code: "chen_demo", label: "演示患者 · 陈梅" },
]

function qrCode(text: string): SVGElement {
  const { data, size } = encode(text, { ecc: "M", border: 2 })
  return svg("svg", { viewBox: `0 0 ${size} ${size}`, class: "qr", role: "img", "aria-label": "登录二维码", "shape-rendering": "crispEdges" },
    svg("rect", { width: size, height: size, fill: "#fff" }),
    svg("path", { d: qrPath(data), fill: "#111" }),
  )
}

/** Runs the scan-to-sign-in loop inside `box`; returns a stop function. */
function scanPanel(box: HTMLElement, done: (s: Session) => void): () => void {
  let stopped = false
  let timer = 0
  const stop = () => {
    stopped = true
    window.clearTimeout(timer)
  }
  const render = (qr: SVGElement | null, status: Parameters<typeof ticketText>[0], left: number | null, renew: () => void) => {
    const t = ticketText(status)
    box.replaceChildren()
    append(box, [
      h("div", { class: `qr-frame ${t.renew ? "faded" : ""}` }, qr, t.renew ? h("button", { class: "btn renew", on: { click: renew } }, "刷新二维码") : null),
      h("p", { class: `scan-title tone-${t.tone}` }, t.title),
      h("p", { class: "muted" }, t.detail),
      left !== null && !t.renew ? h("p", { class: "muted small" }, `${left} 秒后失效`) : null,
    ])
  }
  const start = async () => {
    window.clearTimeout(timer)
    let ticket
    try {
      ticket = await api.ticket()
    } catch {
      render(null, "error", null, () => void start())
      return
    }
    const qr = qrCode(ticket.qr)
    let last: Parameters<typeof ticketText>[0] = "waiting"
    const tick = async () => {
      if (stopped) return
      try {
        const p = await api.poll(ticket.id, ticket.secret)
        last = p.status
        if (p.status === "approved" && p.session) {
          render(qr, "approved", null, () => void start())
          stop()
          done(p.session)
          return
        }
      } catch {
        last = "error"
      }
      const left = secondsLeft(ticket.expires_at, new Date())
      if (left === 0 && (last === "waiting" || last === "scanned")) last = "expired"
      render(qr, last, left, () => void start())
      if (last === "waiting" || last === "scanned") timer = window.setTimeout(() => void tick(), ticket.poll_ms)
    }
    render(qr, "waiting", secondsLeft(ticket.expires_at, new Date()), () => void start())
    timer = window.setTimeout(() => void tick(), ticket.poll_ms)
  }
  void start()
  return stop
}

export function loginPage(mode: "user" | "staff", health: Health | null, signedIn: (s: Session, mode: "user" | "staff") => void): HTMLElement {
  const scanBox = h("div", { class: "scan" })
  let stopScan = () => {}
  const finish = (s: Session) => {
    stopScan()
    keep(s)
    signedIn(s, mode)
  }
  stopScan = scanPanel(scanBox, finish)

  const pwForm = h("form", { class: "stack", autocomplete: "on" },
    h("label", { class: "field" }, h("span", null, "用户名"), h("input", { name: "username", autocomplete: "username", required: true, maxlength: 32 })),
    h("label", { class: "field" }, h("span", null, "密码"), h("input", { name: "password", type: "password", autocomplete: "current-password", required: true, maxlength: 128 })),
    h("button", { class: "btn wide", type: "submit" }, "登录"),
    h("p", { class: "muted small" }, "网页密码由机构管理员开通。连续输错 5 次将锁定 15 分钟。"),
  )
  pwForm.addEventListener("submit", async e => {
    e.preventDefault()
    const f = new FormData(pwForm)
    const btn = pwForm.querySelector("button")
    if (btn) btn.disabled = true
    try {
      finish(await api.password(String(f.get("username") ?? ""), String(f.get("password") ?? "")))
    } catch (err) {
      toast(err instanceof ApiFailure ? err.message : "登录失败")
    } finally {
      if (btn) btn.disabled = false
    }
  })

  const dev = health?.auth.dev
    ? h("details", { class: "dev" },
        h("summary", null, "开发环境登录（仅测试服务器）"),
        h("div", { class: "dev-list" }, DEV_ACCOUNTS.map(a => h("button", {
          class: "chip", type: "button",
          on: { click: async () => { try { finish(await api.dev(a.code)) } catch (err) { toast(err instanceof Error ? err.message : "登录失败") } } },
        }, a.label))),
      )
    : null

  const tab = (m: "user" | "staff", label: string) =>
    h("a", { href: `#/login/${m}`, class: `tab ${mode === m ? "on" : ""}`, role: "tab", "aria-selected": mode === m ? "true" : "false" }, label)

  const page = h("main", { class: "login" },
    h("section", { class: "login-intro" },
      h("p", { class: "brand" }, "CareConnect"),
      h("h1", null, "健康服务平台"),
      h("p", { class: "lead" }, "先看自己的健康状态，再找到为你服务的医生团队。"),
      h("ul", { class: "points" },
        h("li", null, "朝阳医院本院 · 辅助生殖"),
        h("li", null, "朝阳医院常营院区 · 化疗随访"),
        h("li", null, "冠美口腔 · 口腔健康管理"),
      ),
    ),
    h("section", { class: "card login-card" },
      h("nav", { class: "tabs", role: "tablist" }, tab("user", "患者 / 用户"), tab("staff", "机构人员")),
      mode === "user"
        ? h("div", null, scanBox, h("p", { class: "muted small center" }, "还没有建档？请让医生分享邀请卡，或扫描机构的二维码海报。"))
        : h("div", { class: "staff-login" }, pwForm, h("div", { class: "or" }, "或用小程序扫码"), scanBox),
      dev,
    ),
  )
  page.addEventListener("detach", () => stopScan())
  return page
}
