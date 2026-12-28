// 小暖, the companion of design B: a warm blob whose face follows how the person feels.
// Pure functions that return an SVG data URI for <image src>; no `wx` here, so node:test can
// run it. The face never carries meaning alone: every place that shows it also says it in words.

export type Face = "happy" | "calm" | "care" | "worried" | "wow" | "sleepy"
export type Accessory = "" | "glasses" | "cap" | "sprout" | "shield" | "heart"

export interface MascotColors {
  body: string
  accent: string
  ok: string
  honey: string
}

interface FaceDef { eyeL: string; eyeR: string; mouth: string; fill: string; browL: string; browR: string }

const dot = (x: number, y: number) => `M${x} ${y} L${x + 0.01} ${y}`

export const FACES: Record<Face, FaceDef> = {
  happy: { eyeL: "M39 55 Q45 47 51 55", eyeR: "M69 55 Q75 47 81 55", mouth: "M47 69 Q60 82 73 69", fill: "none", browL: "", browR: "" },
  calm: { eyeL: dot(45, 54), eyeR: dot(75, 54), mouth: "M51 71 Q60 77 69 71", fill: "none", browL: "", browR: "" },
  care: { eyeL: dot(45, 55), eyeR: dot(75, 55), mouth: "M53 73 Q60 70 67 73", fill: "none", browL: "M38 45 L50 42", browR: "M82 45 L70 42" },
  worried: { eyeL: dot(45, 56), eyeR: dot(75, 56), mouth: "M50 75 Q55 70 60 75 Q65 80 70 75", fill: "none", browL: "M37 48 L50 41", browR: "M83 48 L70 41" },
  wow: { eyeL: "M39 55 Q45 46 51 55", eyeR: "M69 55 Q75 46 81 55", mouth: "M47 67 Q60 88 73 67 Z", fill: "#5A2A1E", browL: "", browR: "" },
  sleepy: { eyeL: "M39 55 L51 55", eyeR: "M69 55 L81 55", mouth: "M56 72 Q60 76 64 72", fill: "none", browL: "", browR: "" },
}

const BLOB = "M60 7 C90 6 111 27 112 57 C113 89 92 113 60 113 C27 113 7 91 8 58 C9 27 31 8 60 7 Z"
const INK = "#3B2A24"

function accessory(a: Accessory, c: MascotColors): string {
  switch (a) {
    case "glasses":
      return `<circle cx="45" cy="54" r="10" fill="none" stroke="${INK}" stroke-width="3"/><circle cx="75" cy="54" r="10" fill="none" stroke="${INK}" stroke-width="3"/><path d="M55 54 L65 54" stroke="${INK}" stroke-width="3"/>`
    case "cap":
      return `<path d="M30 30 Q60 0 90 30 Z" fill="${c.accent}"/><path d="M84 28 L104 33" stroke="${c.accent}" stroke-width="6" stroke-linecap="round"/><circle cx="60" cy="12" r="5" fill="${c.honey}"/>`
    case "sprout":
      return `<path d="M60 10 L60 0" stroke="#2F7A5F" stroke-width="3" stroke-linecap="round"/><path d="M60 2 C52 -6 42 -2 42 4 C50 6 56 6 60 2 Z" fill="#2F7A5F"/><path d="M60 2 C68 -6 78 -2 78 4 C70 6 64 6 60 2 Z" fill="#5BAE86"/>`
    case "shield":
      return `<g transform="translate(78 62)"><path d="M18 40s16-8 16-20V6L18 0 2 6v14c0 12 16 20 16 20z" fill="${c.ok}" stroke="#FFFFFF" stroke-width="3"/><path d="M11 20l5 5 9-10" fill="none" stroke="#FFFFFF" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></g>`
    case "heart":
      return `<path d="M100 22 c-4 -6 -12 -2 -10 4 c1 4 10 10 10 10 s9 -6 10 -10 c2 -6 -6 -10 -10 -4z" fill="${c.accent}"/>`
    default:
      return ""
  }
}

/** The mascot as an SVG document. */
export function mascotSvg(c: MascotColors, face: Face, acc: Accessory = ""): string {
  const f = FACES[face]
  const brows = f.browL ? `<path d="${f.browL}" stroke-width="3.5"/><path d="${f.browR}" stroke-width="3.5"/>` : ""
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132" viewBox="-6 -8 132 132">` +
    `<ellipse cx="60" cy="118" rx="34" ry="5" fill="rgba(120,60,40,0.12)"/>` +
    `<path d="${BLOB}" fill="${c.body}"/>` +
    `<ellipse cx="40" cy="30" rx="13" ry="8" fill="#FFFFFF" opacity="0.35" transform="rotate(-25 40 30)"/>` +
    `<ellipse cx="34" cy="68" rx="8" ry="5" fill="#FF8C7A" opacity="0.45"/><ellipse cx="86" cy="68" rx="8" ry="5" fill="#FF8C7A" opacity="0.45"/>` +
    `<g fill="none" stroke="${INK}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="${f.eyeL}"/><path d="${f.eyeR}"/><path d="${f.mouth}" fill="${f.fill}" stroke-width="4.5"/>${brows}</g>` +
    accessory(acc, c) +
    `</svg>`
  )
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

/** Base64 of an ASCII string (the SVG above is ASCII only). */
export function base64(s: string): string {
  let out = ""
  for (let i = 0; i < s.length; i += 3) {
    const a = s.charCodeAt(i)
    const b = i + 1 < s.length ? s.charCodeAt(i + 1) : NaN
    const c = i + 2 < s.length ? s.charCodeAt(i + 2) : NaN
    const n = (a << 16) | ((b || 0) << 8) | (c || 0)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!
    out += Number.isNaN(b) ? "=" : B64[(n >> 6) & 63]!
    out += Number.isNaN(c) ? "=" : B64[n & 63]!
  }
  return out
}

/** An <image src> for the mascot. */
export function mascotUri(c: MascotColors, face: Face, acc: Accessory = ""): string {
  return `data:image/svg+xml;base64,${base64(mascotSvg(c, face, acc))}`
}

// ---- moods ------------------------------------------------------------------

export type MoodKey = "great" | "ok" | "meh" | "low" | "bad"

export interface Mood {
  key: MoodKey
  label: string
  emoji: string
  face: Face
  reply: string
  /** Offer a direct line to the care team. */
  reach: boolean
}

export const MOODS: Mood[] = [
  { key: "great", label: "很好", emoji: "😄", face: "happy", reply: "真好！把好状态记下来，医生复诊时也能看到。", reach: false },
  { key: "ok", label: "还行", emoji: "🙂", face: "calm", reply: "稳稳的就很好。记得按时吃药、喝水。", reach: false },
  { key: "meh", label: "一般", emoji: "😐", face: "care", reply: "辛苦了。今天哪里不舒服，可以记一笔。", reach: false },
  { key: "low", label: "不太好", emoji: "😟", face: "worried", reply: "抱抱你。要不要现在记一下症状？需要时可以直接联系医护。", reach: true },
  { key: "bad", label: "很难受", emoji: "😣", face: "worried", reply: "我在。难受得厉害就别等，先联系医护；情况紧急请拨打 120 或去急诊。", reach: true },
]

/** The face for a 0–10 symptom score: calm at 0–3, caring at 4–6, worried at 7 and up. */
export function faceForScore(score: number | null): Face {
  if (score === null) return "calm"
  if (score >= 7) return "worried"
  if (score >= 4) return "care"
  return "happy"
}

/** What 小暖 says while a 0–10 score is chosen. */
export function scoreLine(score: number | null): string {
  if (score === null) return "选一个最接近的数字就好，跳过也没关系。"
  if (score >= 7) return "这个分数比较高，提交后护士会收到提醒。等不及就直接联系医护或去急诊。"
  if (score >= 4) return "有些难受，记下来，医生能更好地帮你调整。"
  if (score >= 1) return "轻微的不适，也值得记一笔。"
  return "没有不适，真好。"
}

/** The accessory that fits a family member: glasses for parents, a cap for children. */
export function accessoryFor(relation: string, careLines: string[] = []): Accessory {
  if (relation === "parent") return "glasses"
  if (relation === "child") return "cap"
  if (careLines.includes("general") || careLines.includes("tcm")) return "sprout"
  return ""
}
