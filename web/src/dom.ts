// A small DOM builder. Text always goes in as text nodes, never as HTML.

export type Child = Node | string | number | null | undefined | false
type Handler = (e: Event) => void
export interface Attrs {
  class?: string
  style?: string
  on?: Partial<Record<keyof HTMLElementEventMap, Handler>>
  [attr: string]: string | number | boolean | undefined | Attrs["on"]
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (k === "on" && v && typeof v === "object") {
      for (const [ev, fn] of Object.entries(v)) if (fn) el.addEventListener(ev, fn as EventListener)
    } else if (v === true) el.setAttribute(k, "")
    else if (v !== false && v !== undefined && typeof v !== "object") el.setAttribute(k, String(v))
  }
  append(el, children)
  return el
}

export function append(el: Element, children: (Child | Child[])[]): void {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue
    el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  }
}

const SVG = "http://www.w3.org/2000/svg"
export function svg(tag: string, attrs: Record<string, string | number>, ...children: Element[]): SVGElement {
  const el = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
  el.append(...children)
  return el
}

export function mount(root: Element, ...children: Child[]): void {
  root.replaceChildren()
  append(root, children)
}

let toastTimer = 0
export function toast(message: string, tone: "good" | "bad" = "bad"): void {
  let el = document.getElementById("toast")
  if (!el) {
    el = h("div", { id: "toast", role: "status", "aria-live": "polite" })
    document.body.append(el)
  }
  el.textContent = message
  el.className = `toast ${tone} show`
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => el?.classList.remove("show"), 3200)
}

/** A modal form. Resolves with the submitted values, or null on cancel. */
export function dialog(title: string, fields: { name: string; label: string; type?: string; value?: string; hint?: string; required?: boolean; options?: { value: string; label: string }[] }[], confirm = "确定"): Promise<Record<string, string> | null> {
  return new Promise(resolve => {
    const d = h("dialog", { class: "dialog" })
    const form = h("form", { method: "dialog" },
      h("h3", null, title),
      fields.map(f => h("label", { class: "field" },
        h("span", null, f.label),
        f.options
          ? h("select", { name: f.name }, f.options.map(o => h("option", { value: o.value, ...(o.value === f.value ? { selected: true } : {}) }, o.label)))
          : h("input", { name: f.name, type: f.type ?? "text", value: f.value ?? "", ...(f.required ? { required: true } : {}), ...(f.type === "password" ? { autocomplete: "off", inputmode: "numeric" } : {}) }),
        f.hint ? h("small", null, f.hint) : null,
      )),
      h("div", { class: "row end" },
        h("button", { type: "button", class: "btn ghost", on: { click: () => { d.close(); resolve(null) } } }, "取消"),
        h("button", { type: "submit", class: "btn" }, confirm),
      ),
    )
    form.addEventListener("submit", e => {
      e.preventDefault()
      const data = new FormData(form)
      const out: Record<string, string> = {}
      for (const f of fields) out[f.name] = String(data.get(f.name) ?? "")
      d.close()
      resolve(out)
    })
    d.addEventListener("cancel", () => resolve(null))
    d.addEventListener("close", () => d.remove())
    d.append(form)
    document.body.append(d)
    d.showModal()
  })
}
