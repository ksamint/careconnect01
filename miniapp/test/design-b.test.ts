// Design B: 小暖, the warm themes, the home model's to-dos and the booking helpers.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { FACES, MOODS, accessoryFor, base64, faceForScore, mascotSvg, mascotUri, scoreLine } from "../miniprogram/lib/mascot.ts"
import { THEMES, WARM_THEMES, homeModel, mascotColors, themeStyle, tokens } from "../miniprogram/lib/view.ts"
import { daysAway, hoursLines, load, parseWindows, partsOfDay, whenText } from "../miniprogram/lib/booking.ts"
import type { HomeView } from "../miniprogram/lib/types.ts"

const golden = (f: string) =>
  (JSON.parse(readFileSync(new URL(`../../api/tests/golden/${f}`, import.meta.url), "utf8")) as { calls: { name: string; response: { data: unknown } }[] }).calls
const call = <T>(f: string, name: string): T => {
  const c = golden(f).find(x => x.name === name)
  if (!c) throw new Error(`missing ${name}`)
  return c.response.data as T
}

test("base64 matches node's encoder", () => {
  for (const s of ["", "a", "ab", "abc", "abcd", mascotSvg(mascotColors("peach"), "happy", "glasses")]) {
    assert.equal(base64(s), Buffer.from(s, "ascii").toString("base64"))
  }
})

test("mascot: every face and accessory renders a well-formed, ASCII-only SVG", () => {
  for (const face of Object.keys(FACES) as (keyof typeof FACES)[]) {
    for (const acc of ["", "glasses", "cap", "sprout", "shield", "heart"] as const) {
      const svg = mascotSvg(mascotColors("sky"), face, acc)
      assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/)
      assert.ok(/^[\x20-\x7e]*$/.test(svg), `${face}/${acc} ASCII`)
      assert.equal((svg.match(/<svg/g) ?? []).length, 1)
    }
  }
  assert.match(mascotUri(mascotColors("honey"), "calm"), /^data:image\/svg\+xml;base64,/)
  assert.match(mascotSvg(mascotColors("honey"), "calm"), new RegExp(THEMES.honey.body))
})

test("mood replies: the two low moods offer the care team, and 很难受 names emergency help", () => {
  assert.deepEqual(MOODS.filter(m => m.reach).map(m => m.label), ["不太好", "很难受"])
  assert.match(MOODS.find(m => m.key === "bad")!.reply, /120|急诊/)
})

test("score reaction: calm, caring, worried; 7+ says the nurse is alerted", () => {
  assert.deepEqual([null, 0, 3, 4, 6, 7, 10].map(faceForScore), ["calm", "happy", "happy", "care", "care", "worried", "worried"])
  assert.match(scoreLine(7), /护士/)
  assert.match(scoreLine(null), /跳过/)
  assert.equal(accessoryFor("parent"), "glasses")
  assert.equal(accessoryFor("child"), "cap")
})

test("warm themes: readable text, the senior theme is larger, unknown falls back to 暖桃", () => {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!
  }
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]
    return (x + 0.05) / (y + 0.05)
  }
  for (const t of WARM_THEMES) {
    const k = THEMES[t]
    assert.ok(ratio(k.ink, k.bg) >= 7, `${t} ink on background`)
    assert.ok(ratio(k.sub, k.card) >= 4.5, `${t} secondary text`)
    assert.ok(ratio(k.onAccent, k.accent) >= 4.5, `${t} button text`)
  }
  assert.equal(THEMES.honey.font, 36)
  assert.equal(tokens("").bg, THEMES.peach.bg)
  assert.match(themeStyle("dawn"), /--body:#F4A9B8/)
})

test("home model: the next visit becomes a to-do and shows on its care card", () => {
  const home = call<HomeView>("schedule.json", "patient home")
  const m = homeModel(home, 9, "2026-12-02")
  const visit = m.todo.find(t => t.key.startsWith("v-"))
  assert.ok(visit, "visit to-do")
  assert.match(visit.title, /后天 · 洁牙/)
  assert.match(visit.path, /^\/pages\/booking\/booking\?record=rec_demo_p01$/)
  const card = m.care.find(c => c.recordId === "rec_demo_p01")!
  assert.equal(card.next?.away, "后天")
  assert.equal(card.bookPath, "/pages/booking/booking?record=rec_demo_p01")
  const themed = homeModel(call<HomeView>("schedule.json", "home in her theme"), 9, "2026-12-02")
  assert.equal(themed.theme, "peach")
  assert.equal(themed.persons[0]?.bg, THEMES.peach.body)
})

test("booking helpers", () => {
  assert.equal(whenText("2026-12-04T09:00"), "12月4日 周五 09:00")
  assert.deepEqual(["2026-12-02T10:00", "2026-12-03T10:00", "2026-12-04T10:00", "2026-12-09T10:00"].map(s => daysAway(s, "2026-12-02")), ["今天", "明天", "后天", "7 天后"])
  assert.deepEqual(partsOfDay(["09:00", "11:30", "13:30", "18:30"]).map(p => [p.label, p.slots.length]), [["上午", 2], ["下午", 1], ["晚上", 1]])
  assert.deepEqual(parseWindows("9:00-12:00，13:30–18:00", 2), [
    { weekday: 2, opens: "09:00", closes: "12:00" },
    { weekday: 2, opens: "13:30", closes: "18:00" },
  ])
  assert.deepEqual(parseWindows("休息", 7), [])
  assert.equal(parseWindows("上午", 1), null)
  const lines = hoursLines([{ weekday: 1, opens: "13:30", closes: "18:00" }, { weekday: 1, opens: "09:00", closes: "12:00" }])
  assert.equal(lines[0]?.text, "09:00–12:00 · 13:30–18:00")
  assert.equal(lines[6]?.text, "休息")
  assert.equal(load({ day: "", weekday: 1, closed: null, capacity_minutes: 0, booked_minutes: 30, counts: { booked: 1, arrived: 0, done: 0, no_show: 0, cancelled: 0 } }), 0)
})

test("reminder line says what will happen, or why not", async () => {
  const { reminderLine } = await import("../miniprogram/lib/booking.ts")
  const r = { plan_text: "就诊前一天 18:00、就诊前 2 小时提醒", consent: true, credits: 0 }
  assert.equal(reminderLine(r, true), "预约时点「允许」，小暖就会在就诊前一天 18:00、就诊前 2 小时通过微信提醒你。")
  assert.equal(reminderLine({ ...r, credits: 1 }, true), "小暖会在就诊前一天 18:00、就诊前 2 小时通过微信提醒你（还可提醒 1 次）。")
  assert.equal(reminderLine(r, false), "科室会在就诊前一天 18:00、就诊前 2 小时提醒；微信消息还没开通，请记好时间。")
  assert.equal(reminderLine({ ...r, consent: false }, true), "你关闭了就诊前提醒，可以在「隐私与授权」里打开。")
  assert.equal(reminderLine({ ...r, plan_text: "不发送就诊前提醒" }, true), "这个科室暂不发送就诊前提醒。")
})
