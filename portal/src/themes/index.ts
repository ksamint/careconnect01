// Theme table (`B5`): theme code id → renderer.
import { companion } from "./companion.ts";
import { atelier } from "./atelier.ts";
import { bloom } from "./bloom.ts";
import { almanac } from "./almanac.ts";
import type { ThemeRenderer } from "./types.ts";

export const themes: Record<string, ThemeRenderer> = { companion, atelier, bloom, almanac };

export { companion, petSvg } from "./companion.ts";
export { atelier } from "./atelier.ts";
export { bloom } from "./bloom.ts";
export { almanac } from "./almanac.ts";
export { bookingConfirm, bookingFlow, defaultBookIntro, newBooking } from "./booking.ts";
export { meTab } from "./me.ts";
export type * from "./types.ts";
