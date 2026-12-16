// `MouthView`: the `.mouth` element hosting the 3D tooth chart. It forwards
// touch, mouse and wheel input to the WebGL viewer, applies the default pose,
// and falls back to a flat 2D chart (`.chart2d` of `.dot` buttons) when WebGL
// is unavailable or fails.

import type { MouthScene } from "./models.ts";
import { createViewer } from "./viewer.ts";
import type { CanvasAdapter, Marker, Point, Viewer } from "./viewer.ts";

export interface MouthOptions {
  scene: MouthScene;
  /** Markers to show, given the selected marker id ("" for none). */
  markers(selected: string): Marker[];
  onSelect(id: string): void;
}

function decodeBase64(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export class MouthView {
  readonly el: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly resizeObserver: ResizeObserver;
  private viewer: Viewer | null = null;
  private opts: MouthOptions | null = null;
  private selected = "";
  private readonly hidden = new Set<string>();
  private mouseDown = false;
  private fallback = false;

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "mouth";
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("aria-label", "3D tooth chart");
    this.el.append(this.canvas);
    const canvas = this.canvas;
    const localPoints = (points: Iterable<{ clientX: number; clientY: number }>): Point[] => {
      const rect = canvas.getBoundingClientRect();
      return Array.from(points, (p) => ({ x: p.clientX - rect.left, y: p.clientY - rect.top }));
    };
    canvas.addEventListener(
      "touchstart",
      (event) => {
        event.preventDefault();
        this.viewer?.touchStart(localPoints(event.touches));
      },
      { passive: false },
    );
    canvas.addEventListener(
      "touchmove",
      (event) => {
        event.preventDefault();
        this.viewer?.touchMove(localPoints(event.touches));
      },
      { passive: false },
    );
    canvas.addEventListener(
      "touchend",
      (event) => {
        event.preventDefault();
        this.viewer?.touchEnd(localPoints(event.touches));
      },
      { passive: false },
    );
    canvas.addEventListener("touchcancel", () => this.viewer?.touchCancel());
    canvas.addEventListener("mousedown", (event) => {
      this.mouseDown = true;
      this.viewer?.touchStart(localPoints([event]));
    });
    window.addEventListener("mousemove", (event) => {
      if (this.mouseDown) this.viewer?.touchMove(localPoints([event]));
    });
    window.addEventListener("mouseup", () => {
      if (this.mouseDown) {
        this.mouseDown = false;
        this.viewer?.touchEnd([]);
      }
    });
    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        const [point] = localPoints([event]);
        this.pinch(point, event.deltaY < 0 ? 1.12 : 1 / 1.12);
      },
      { passive: false },
    );
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.el);
  }

  private size(): { w: number; h: number } {
    const rect = this.el.getBoundingClientRect();
    return { w: Math.max(1, rect.width), h: Math.max(1, rect.height) };
  }

  private resize(): void {
    const { w, h } = this.size();
    this.viewer?.resize(w, h, window.devicePixelRatio || 1);
  }

  /** Zooms by `factor` about `at` (default: the centre) via a synthetic two-finger pinch. */
  pinch(at: Point | undefined, factor: number): void {
    const viewer = this.viewer;
    if (!viewer) return;
    const { w, h } = this.size();
    const centre = at ?? { x: w / 2, y: h / 2 };
    const half = 40;
    viewer.touchStart([
      { x: centre.x - half, y: centre.y },
      { x: centre.x + half, y: centre.y },
    ]);
    viewer.touchMove([
      { x: centre.x - half * factor, y: centre.y },
      { x: centre.x + half * factor, y: centre.y },
    ]);
    viewer.touchEnd([]);
  }

  mount(opts: MouthOptions): void {
    this.opts = opts;
    this.selected = "";
    this.viewer?.dispose();
    this.viewer = null;
    this.el.querySelector(".chart2d")?.remove();
    this.canvas.hidden = false;
    this.fallback = false;
    const canvas = this.canvas;
    const adapter: CanvasAdapter = {
      get width() {
        return canvas.width;
      },
      set width(value) {
        canvas.width = value;
      },
      get height() {
        return canvas.height;
      },
      set height(value) {
        canvas.height = value;
      },
      getContext: () =>
        canvas.getContext("webgl", { antialias: true, preserveDrawingBuffer: true }),
      requestAnimationFrame: (callback) => window.requestAnimationFrame(callback),
      cancelAnimationFrame: (handle) => window.cancelAnimationFrame(handle),
    };
    const { w, h } = this.size();
    this.viewer = createViewer({
      canvas: adapter,
      scene: opts.scene,
      width: w,
      height: h,
      pixelRatio: window.devicePixelRatio || 1,
      decodeBase64,
      onFallback: () => this.showFallback(),
      onSelect: (id) => opts.onSelect(id),
    });
    if (this.viewer) {
      for (const group of this.hidden) this.viewer.setVisible(group, false);
      this.viewer.setMarkers(opts.markers(""));
      this.pose();
    }
  }

  /** Default camera pose: a short one-finger drag (tilt and turn) then a 1.75× zoom. */
  private pose(): void {
    const viewer = this.viewer;
    if (!viewer) return;
    const start = { x: 40, y: 40 };
    viewer.touchStart([start]);
    viewer.touchMove([{ x: start.x + 15, y: start.y + 25 }]);
    viewer.touchMove([{ x: start.x + 30, y: start.y + 50 }]);
    viewer.touchEnd([]);
    this.pinch(undefined, 1.75);
  }

  select(id: string): void {
    this.selected = id;
    if (this.opts) this.viewer?.setMarkers(this.opts.markers(id));
    if (this.fallback) this.drawFallback();
  }

  refresh(): void {
    this.select(this.selected);
  }

  /** Shows or hides a mesh group; returns whether it is now visible. */
  toggle(group: string): boolean {
    if (this.hidden.has(group)) this.hidden.delete(group);
    else this.hidden.add(group);
    this.viewer?.setVisible(group, !this.hidden.has(group));
    if (this.fallback) this.drawFallback();
    return !this.hidden.has(group);
  }

  isVisible(group: string): boolean {
    return !this.hidden.has(group);
  }

  reset(): void {
    this.viewer?.reset();
    this.pose();
  }

  private showFallback(): void {
    this.viewer?.dispose();
    this.viewer = null;
    this.fallback = true;
    this.canvas.hidden = true;
    this.drawFallback();
  }

  /** Top-down 2D chart: one `.dot` button per visible tooth anchor (x → left, z → top). */
  private drawFallback(): void {
    const opts = this.opts;
    if (!opts) return;
    this.el.querySelector(".chart2d")?.remove();
    const teeth = (opts.scene.anchors ?? []).filter(
      (anchor) => anchor.name.startsWith("t") && !this.hidden.has(anchor.group),
    );
    const anchors = opts.scene.anchors ?? [];
    const xs = anchors.map((anchor) => anchor.position[0]);
    const zs = anchors.map((anchor) => anchor.position[2]);
    const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    const extent = Math.max(maxX - minX, maxZ - minZ) * 1.15;
    const midX = (minX + maxX) / 2;
    const midZ = (minZ + maxZ) / 2;
    const markersById = new Map(opts.markers(this.selected).map((marker) => [marker.id, marker]));
    const html = teeth
      .map((anchor) => {
        const fdi = anchor.name.slice(1);
        const marker = markersById.get(anchor.name);
        const left = 50 + ((anchor.position[0] - midX) / extent) * 100;
        const top = 50 + ((anchor.position[2] - midZ) / extent) * 100;
        const color = marker ? `rgb(${marker.color.join(",")})` : "#ccc";
        return `<button class="dot" data-tooth="${fdi}" style="left:${left}%;top:${top}%;--c:${color}" aria-label="${fdi}">${fdi}</button>`;
      })
      .join("");
    const chart = document.createElement("div");
    chart.className = "chart2d";
    chart.innerHTML = html;
    chart.addEventListener("click", (event) => {
      const target = event.target;
      const dot = target instanceof Element ? target.closest<HTMLElement>("[data-tooth]") : null;
      if (dot) opts.onSelect(`t${dot.dataset.tooth ?? ""}`);
    });
    this.el.append(chart);
  }
}
