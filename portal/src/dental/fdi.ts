// Chinese names of teeth by FDI two-digit notation (quadrants 1–4 permanent, 5–8 primary).

const QUADRANTS = ["右上", "左上", "左下", "右下"];

const PRIMARY_TEETH = [
  "",
  "乳中切牙",
  "乳侧切牙",
  "乳尖牙",
  "第一乳磨牙",
  "第二乳磨牙",
];

const PERMANENT_TEETH = [
  "",
  "中切牙",
  "侧切牙",
  "尖牙",
  "第一前磨牙",
  "第二前磨牙",
  "第一磨牙",
  "第二磨牙",
  "智齿",
];

export function toothName(fdi: number): string {
  const quadrant = Math.floor(fdi / 10);
  const position = fdi % 10;
  const primary = quadrant >= 5;
  return (
    QUADRANTS[(primary ? quadrant - 4 : quadrant) - 1] +
    (primary ? PRIMARY_TEETH[position] : PERMANENT_TEETH[position])
  );
}
