import "./styles.css"
import { ApiFailure, api, session } from "./api.ts"
import { adminPage, eproPage, participantPage, projectPage } from "./admin.ts"
import { clinicPage, clinicRecordPage } from "./clinic.ts"
import { dialog, h, mount, toast } from "./dom.ts"
import { applyTheme, homePage } from "./home.ts"
import { loginPage } from "./login.ts"
import { bookPage } from "./schedule.ts"
import { landing, needsStaff, parseRoute, routeHash, staffSummary } from "./model.ts"
import type { Health } from "./api.ts"
import type { MeView } from "../../miniapp/miniprogram/lib/types.ts"

const root = document.getElementById("app")!
let health: Health | null = null
let current: HTMLElement | null = null

function shell(me: MeView, page: HTMLElement): HTMLElement {
  const staff = me.roles.length > 0
  const here = location.hash
  const link = (href: string, label: string, on: boolean) => h("a", { href, class: `nav-link ${on ? "on" : ""}` }, label)
  return h("div", { class: "shell" },
    h("header", { class: "topbar" },
      h("a", { href: "#/home", class: "logo" }, "CareConnect"),
      h("nav", { class: "nav" },
        link("#/home", "我的健康", here.startsWith("#/home") || here === ""),
        staff ? link("#/admin", "机构工作台", here.startsWith("#/admin")) : null,
        link("#/account", me.account.display_name || me.self_person.name || "账号", here.startsWith("#/account")),
      ),
    ),
    page,
    h("footer", { class: "foot muted small" }, staff ? `机构人员 · ${staffSummary(me)}` : "CareConnect 健康服务平台"),
  )
}

function accountPage(me: MeView): HTMLElement {
  const change = async () => {
    const r = await dialog("修改网页密码", [
      { name: "current", label: "当前密码", type: "password", required: true },
      { name: "next", label: "新密码（至少 10 个字符）", type: "password", required: true },
    ], "保存")
    if (!r) return
    try {
      await api.changePassword(r.current ?? "", r.next ?? "")
      toast("密码已修改", "good")
    } catch (e) { toast(e instanceof Error ? e.message : "修改失败") }
  }
  return h("main", { class: "page narrow" },
    h("h1", null, "账号"),
    h("section", { class: "card" },
      h("p", null, h("strong", null, me.self_person.name || "未填写姓名"), " ", h("span", { class: "muted" }, me.self_person.phone ? `· ${me.self_person.phone.slice(0, 3)}****${me.self_person.phone.slice(7)}` : "")),
      me.roles.length ? h("p", { class: "muted" }, staffSummary(me)) : h("p", { class: "muted" }, "个人资料请在小程序「我的」中修改。"),
      h("div", { class: "row" },
        me.roles.length ? h("button", { class: "btn ghost", on: { click: () => void change() } }, "修改网页密码") : null,
        h("button", { class: "btn", on: { click: async () => { await api.logout().catch(() => undefined); location.hash = "#/login/user" } } }, "退出登录"),
      ),
    ),
  )
}

async function render(): Promise<void> {
  const route = parseRoute(location.hash)
  current?.dispatchEvent(new Event("detach"))
  health ??= await api.health().catch(() => null)
  if (route.page === "login" || !session()) {
    applyTheme("peach")
    const mode = route.page === "login" ? route.mode : needsStaff(route) ? "staff" : "user"
    current = loginPage(mode, health, (s, m) => {
      location.hash = routeHash(landing(s.me, m))
    })
    mount(root, current)
    return
  }
  const reload = () => void render()
  try {
    const me = await api.me()
    let page: HTMLElement
    if (needsStaff(route) && me.roles.length === 0) {
      page = h("main", { class: "page" }, h("p", { class: "card" }, "这个页面只对机构人员开放。"))
    } else {
      switch (route.page) {
        case "home": page = homePage(await api.home(route.person), reload); break
        case "account": page = accountPage(me); break
        case "admin": page = adminPage(me, await api.projects()); break
        case "project": {
          const p = (await api.projects()).find(x => x.project.id === route.id)
          page = p ? await projectPage(p, route.tab, reload) : h("main", { class: "page" }, h("p", { class: "card" }, "没有这个项目的权限。"))
          break
        }
        case "epro": page = await eproPage(route.id, route.tab, reload); break
        case "participant": page = await participantPage(route.id, reload); break
        case "clinic": {
          const p = (await api.projects()).find(x => x.project.id === route.id && x.my_role !== "researcher")
          page = p ? await clinicPage(p, route, reload) : h("main", { class: "page" }, h("p", { class: "card" }, "没有这个科室工作台的权限。"))
          break
        }
        case "clinicRecord": page = await clinicRecordPage(route.id, reload); break
        case "book": {
          const [v, info] = await Promise.all([api.booking(route.record), api.server()])
          page = bookPage(v, info.reminders.wechat, reload)
          break
        }
      }
    }
    if (route.page !== "home") applyTheme(me.account.theme)
    document.documentElement.classList.toggle("ws-mode", route.page === "clinic" || route.page === "clinicRecord")
    current = shell(me, page)
    mount(root, current)
  } catch (e) {
    if (e instanceof ApiFailure && e.status === 401) {
      location.hash = needsStaff(route) ? "#/login/staff" : "#/login/user"
      return
    }
    mount(root, h("main", { class: "page" }, h("p", { class: "card notice warn" }, e instanceof Error ? e.message : "加载失败"), h("a", { href: "#/home" }, "返回")))
  }
}

window.addEventListener("hashchange", () => void render())
void render()
