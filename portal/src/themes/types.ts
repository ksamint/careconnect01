// Types shared by the theme renderers and the app shell.
import type { Catalog, Slot, View } from "../core/types.ts";

/** What every renderer reads (`It()` in the bundle). */
export interface RenderContext {
  /** The current view; throws when no view is loaded yet. */
  readonly v: View;
  /** The booking catalog; throws when it could not be loaded. */
  readonly catalog: Catalog;
  doctorName(id: string): string;
  clinicName(id: string): string;
  personName(id: string): string;
}

/** Options passed to a theme's care tab. */
export interface CareOptions {
  /** Before/after slider position, percent. */
  split: number;
}

/** Icon names of the four tabs: home, care, book, me. */
export type TabIcons = readonly [string, string, string, string];

/**
 * One persona theme. Every theme has a home and a care tab; the book tab
 * falls back to the default intro when `bookIntro` is absent, and the me
 * tab is shared by all themes.
 */
export interface ThemeRenderer {
  icons: TabIcons;
  home(ctx: RenderContext): string;
  care(ctx: RenderContext, opts: CareOptions): string;
  bookIntro?(ctx: RenderContext): string;
}

/** Availability of a day in the almanac calendar. */
export type DayAvailability = "free" | "full" | "closed";

/** Booking flow state (`y2` in the bundle). */
export interface BookingState {
  who: string;
  service: string;
  clinic: string;
  doctor: string;
  date: string;
  time: string;
  slots: Slot[] | null;
  days: Record<string, DayAvailability> | null;
}

/** How the booking flow shows dates: a 3-week calendar or a 14-day strip. */
export type DatePicker = "calendar" | "strip";
