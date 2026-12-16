// WebGL dentition viewer: draws the mesh groups of a `MouthScene` with an orbit
// camera, overlays round markers, and turns touch gestures (one finger to
// rotate, two to pinch-zoom/pan, a still tap to select) into camera changes.
// Any WebGL failure disposes the viewer and calls `onFallback`.

import { inflateSync } from "fflate";
import type { MeshChunk, MouthScene, Vec3 } from "./models.ts";

export interface Marker {
  id: string;
  position: Vec3;
  group: string;
  color: Vec3;
}

export interface Point {
  x: number;
  y: number;
}

/** The slice of a canvas the viewer uses (lets the host choose context attributes). */
export interface CanvasAdapter {
  width: number;
  height: number;
  getContext(contextId: "webgl"): WebGLRenderingContext | null;
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(handle: number): void;
}

export interface ViewerOptions {
  canvas: CanvasAdapter;
  scene: MouthScene;
  /** CSS pixel size of the drawing area. */
  width: number;
  height: number;
  pixelRatio?: number;
  /** Draw the low-detail meshes while the camera is moving. */
  lowDetailOnMotion?: boolean;
  decodeBase64(base64: string): ArrayBuffer;
  /** Called once per frame while playback is on, with the elapsed ms (clamped to 0–150). */
  onTick?(elapsedMs: number): void;
  onSelect?(markerId: string): void;
  onFallback(error: Error): void;
}

export interface Viewer {
  resize(width: number, height: number, pixelRatio?: number): void;
  setPlayback(playing: boolean): void;
  setVisible(group: string, visible: boolean): void;
  setMarkers(markers: Marker[]): void;
  /** Nearest visible marker within 22 CSS px of (x, y). */
  hitTest(x: number, y: number): string | undefined;
  touchStart(points: Point[]): void;
  touchMove(points: Point[]): void;
  touchEnd(points: Point[]): void;
  touchCancel(): void;
  reset(): void;
  dispose(): void;
}

interface Renderer {
  draw(
    transform: Float32Array,
    hiddenGroups: Set<string>,
    lowDetail: boolean,
    markerData: Float32Array,
    pixelScale: number,
  ): void;
  dispose(): void;
}

interface MeshBuffers {
  vertices: WebGLBuffer;
  indices: WebGLBuffer;
}

interface Camera {
  yaw: number;
  pitch: number;
  zoom: number;
  x: number;
  y: number;
}

/** Centroid of the first one or two touches; `span` is the finger distance (0 for one finger). */
interface Gesture {
  x: number;
  y: number;
  span: number;
}

const MESH_VERTEX_SHADER = `
  attribute vec3 pos;
  attribute vec4 color;
  uniform mat4 transform;
  varying lowp vec3 rgb;
  void main() {
    gl_Position = transform * vec4(pos, 1.0);
    rgb = color.rgb;
  }`;

const MARKER_VERTEX_SHADER = `
  attribute vec2 pos;
  attribute vec3 color;
  uniform float diameter;
  varying lowp vec3 rgb;
  void main() {
    gl_Position = vec4(pos, 0.0, 1.0);
    gl_PointSize = diameter;
    rgb = color;
  }`;

const MARKER_FRAGMENT_BODY = `
  float radius = distance(gl_PointCoord, vec2(0.5));
  if (radius > 0.5) discard;
  gl_FragColor = vec4(mix(rgb, vec3(1.0), smoothstep(0.33, 0.43, radius)), 1.0);`;

/** Bytes per mesh vertex: int16 x, y, z + normalized RGBA8. */
const VERTEX_STRIDE = 10;
/** Floats per projected marker: clip x, y + RGB. */
const MARKER_FLOATS = 5;

function createRenderer({
  canvas,
  scene,
  decodeBase64,
}: Pick<ViewerOptions, "canvas" | "scene" | "decodeBase64">): Renderer {
  const gl = canvas.getContext("webgl");
  if (!gl) throw Error("WebGL unavailable");
  const meshCache = new Map<MeshChunk, MeshBuffers>();
  const buffers: WebGLBuffer[] = [];
  const programs: WebGLProgram[] = [];

  const dispose = () => {
    meshCache.clear();
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    for (const program of programs) gl.deleteProgram(program);
    buffers.length = programs.length = 0;
  };

  const createBuffer = (): WebGLBuffer => {
    const buffer = gl.createBuffer();
    if (!buffer) throw Error("Cannot allocate WebGL buffer");
    buffers.push(buffer);
    return buffer;
  };

  const createProgram = (vertexSource: string, fragmentBody: string): WebGLProgram => {
    const program = gl.createProgram();
    if (!program) throw Error("Cannot allocate WebGL program");
    programs.push(program);
    const attachShader = (type: GLenum, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) throw Error("Cannot allocate WebGL shader");
      try {
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
          throw Error("Shader compilation failed");
        gl.attachShader(program, shader);
      } finally {
        gl.deleteShader(shader);
      }
    };
    attachShader(gl.VERTEX_SHADER, vertexSource);
    attachShader(
      gl.FRAGMENT_SHADER,
      `precision mediump float; varying lowp vec3 rgb; void main() { ${fragmentBody} }`,
    );
    gl.bindAttribLocation(program, 0, "pos");
    gl.bindAttribLocation(program, 1, "color");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error("Shader link failed");
    return program;
  };

  const meshBuffers = (chunk: MeshChunk): MeshBuffers => {
    const cached = meshCache.get(chunk);
    if (cached) return cached;
    const vertexBytes = inflateSync(new Uint8Array(decodeBase64(chunk.vertices)));
    const indexBytes = inflateSync(new Uint8Array(decodeBase64(chunk.indices)));
    const vertexCount = vertexBytes.length / VERTEX_STRIDE;
    if (
      !Number.isInteger(vertexCount) ||
      vertexCount < 1 ||
      vertexCount > 65536 ||
      !Number.isInteger(chunk.triangles) ||
      chunk.triangles < 1 ||
      indexBytes.length !== chunk.triangles * 6
    )
      throw Error("Invalid mesh dimensions");
    const indexView = new DataView(indexBytes.buffer, indexBytes.byteOffset, indexBytes.byteLength);
    for (let offset = 0; offset < indexBytes.length; offset += 2)
      if (indexView.getUint16(offset, true) >= vertexCount) throw Error("Invalid vertex index");
    const mesh: MeshBuffers = { vertices: createBuffer(), indices: createBuffer() };
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertices);
    gl.bufferData(gl.ARRAY_BUFFER, vertexBytes, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indexBytes, gl.STATIC_DRAW);
    if (gl.getError() !== gl.NO_ERROR) throw Error("WebGL mesh upload failed");
    meshCache.set(chunk, mesh);
    return mesh;
  };

  try {
    const meshProgram = createProgram(MESH_VERTEX_SHADER, "gl_FragColor = vec4(rgb, 1.0);");
    const markerProgram = createProgram(MARKER_VERTEX_SHADER, MARKER_FRAGMENT_BODY);
    const transformLocation = gl.getUniformLocation(meshProgram, "transform");
    const diameterLocation = gl.getUniformLocation(markerProgram, "diameter");
    const markerBuffer = createBuffer();
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.clearColor(0.955, 0.962, 0.97, 1);
    return {
      draw: (transform, hiddenGroups, lowDetail, markerData, pixelScale) => {
        if (gl.isContextLost?.()) throw Error("WebGL context lost");
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.enable(gl.DEPTH_TEST);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(meshProgram);
        gl.uniformMatrix4fv(transformLocation, false, transform);
        for (const group of scene.groups)
          if (!hiddenGroups.has(group.name))
            for (const chunk of lowDetail ? group.low : group.medium) {
              const mesh = meshBuffers(chunk);
              gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertices);
              gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
              gl.vertexAttribPointer(0, 3, gl.SHORT, false, VERTEX_STRIDE, 0);
              gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, VERTEX_STRIDE, 6);
              gl.drawElements(gl.TRIANGLES, chunk.triangles * 3, gl.UNSIGNED_SHORT, 0);
            }
        if (markerData.length) {
          gl.disable(gl.DEPTH_TEST);
          gl.useProgram(markerProgram);
          gl.uniform1f(diameterLocation, 16 * pixelScale);
          gl.bindBuffer(gl.ARRAY_BUFFER, markerBuffer);
          gl.bufferData(gl.ARRAY_BUFFER, markerData, gl.DYNAMIC_DRAW);
          gl.vertexAttribPointer(0, 2, gl.FLOAT, false, MARKER_FLOATS * 4, 0);
          gl.vertexAttribPointer(1, 3, gl.FLOAT, false, MARKER_FLOATS * 4, 8);
          gl.drawArrays(gl.POINTS, 0, markerData.length / MARKER_FLOATS);
        }
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const initialCamera = (): Camera => ({ yaw: 0.35, pitch: 0.83, zoom: 1, x: 0, y: 0 });

function gestureOf(points: Point[]): Gesture | undefined {
  const [first, second] = points;
  if (first)
    return second
      ? {
          x: (first.x + second.x) / 2,
          y: (first.y + second.y) / 2,
          span: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
        }
      : { x: first.x, y: first.y, span: 0 };
}

export function createViewer(options: ViewerOptions): Viewer | null {
  const { canvas, scene, onTick, onSelect, onFallback } = options;
  const { center, scale } = scene;
  const { lowDetailOnMotion = false } = options;
  let { width, height, pixelRatio = 1 } = options;

  let renderScale = 1;
  let renderer: Renderer | undefined;
  let frameHandle: number | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let playing = false;
  let interacting = false;
  let minimumQuality = false;
  let lastTick: number | undefined;
  let sampledFrames = 0;
  let slowFrames = 0;
  let camera = initialCamera();
  let gesture = gestureOf([]);
  let tapStart: Gesture | undefined;
  const hiddenGroups = new Set<string>();
  const transform = new Float32Array(16);
  let markers: Marker[] = [];
  let markerData = new Float32Array(0);
  const projectedIds: string[] = [];

  function applySize() {
    if (!(width > 0 && height > 0 && Number.isFinite(width + height + pixelRatio)))
      throw Error("Invalid canvas size");
    renderScale = minimumQuality ? 1 : clamp(pixelRatio, 1, 1.5);
    canvas.width = Math.round(width * renderScale);
    canvas.height = Math.round(height * renderScale);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (frameHandle !== undefined) canvas.cancelAnimationFrame(frameHandle);
    clearTimeout(settleTimer);
    renderer?.dispose();
    renderer = undefined;
    markerData = new Float32Array(0);
    markers = [];
    projectedIds.length = 0;
  }

  function fail(error: unknown) {
    dispose();
    onFallback(error instanceof Error ? error : Error("WebGL rendering failed"));
  }

  /** Rebuilds `transform` from the camera and returns the visible markers in clip space. */
  function project(): Float32Array {
    const { yaw, pitch, zoom } = camera;
    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    const sinPitch = Math.sin(pitch);
    const cosPitch = Math.cos(pitch);
    // Vertices are int16; the bounding sphere of ±32767 cubes has radius √3·32767.
    const depthScale = 1 / (Math.sqrt(3) * 32767);
    const pixelScale = zoom * depthScale * Math.min(width, height);
    const scaleX = pixelScale / width;
    const scaleY = pixelScale / height;
    transform.set([
      cosYaw * scaleX,
      -sinYaw * sinPitch * scaleY,
      -sinYaw * cosPitch * depthScale,
      0,
      0,
      cosPitch * scaleY,
      -sinPitch * depthScale,
      0,
      -sinYaw * scaleX,
      -cosYaw * sinPitch * scaleY,
      -cosYaw * cosPitch * depthScale,
      0,
      camera.x,
      camera.y,
      0,
      1,
    ]);
    projectedIds.length = 0;
    if (markerData.length < markers.length * MARKER_FLOATS)
      markerData = new Float32Array(markers.length * MARKER_FLOATS);
    let length = 0;
    for (const marker of markers) {
      if (marker.group && hiddenGroups.has(marker.group)) continue;
      const { position, color } = marker;
      const mx = (position[0] - center[0]) / scale;
      const my = (position[1] - center[1]) / scale;
      const mz = (position[2] - center[2]) / scale;
      const clipX = mx * transform[0] + mz * transform[8] + transform[12];
      const clipY = mx * transform[1] + my * transform[5] + mz * transform[9] + transform[13];
      if (Math.abs(clipX) > 1 || Math.abs(clipY) > 1) continue;
      projectedIds.push(marker.id);
      markerData[length++] = clipX;
      markerData[length++] = clipY;
      markerData[length++] = color[0] / 255;
      markerData[length++] = color[1] / 255;
      markerData[length++] = color[2] / 255;
    }
    return markerData.subarray(0, length);
  }

  function hitTest(x: number, y: number): string | undefined {
    let best = 22;
    let hit: string | undefined;
    for (let i = 0; i < projectedIds.length; i++) {
      const dx = ((1 + markerData[i * MARKER_FLOATS]) * width) / 2 - x;
      const dy = ((1 - markerData[i * MARKER_FLOATS + 1]) * height) / 2 - y;
      const distance = Math.hypot(dx, dy);
      if (distance <= best) {
        best = distance;
        hit = projectedIds[i];
      }
    }
    return hit;
  }

  function schedule() {
    if (!disposed && frameHandle === undefined) frameHandle = canvas.requestAnimationFrame(frame);
  }

  function frame() {
    if (disposed) return;
    const now = Date.now();
    const elapsed = lastTick === undefined ? 0 : now - lastTick;
    if (playing && onTick && elapsed >= 0 && elapsed < 32 && lastTick !== undefined) {
      frameHandle = undefined;
      schedule();
      return;
    }
    if (playing && onTick) {
      lastTick = now;
      onTick(clamp(elapsed, 0, 150));
    }
    frameHandle = undefined;
    if (!renderer) return;
    try {
      const visibleMarkers = project();
      const lowDetail = minimumQuality || (lowDetailOnMotion && (interacting || playing));
      renderer.draw(transform, hiddenGroups, lowDetail, visibleMarkers, renderScale);
      if (interacting || playing) {
        const tickBudget = playing && onTick && elapsed < 300 ? elapsed : 0;
        if (Math.max(Date.now() - now, tickBudget) > (minimumQuality ? 75 : 55)) slowFrames++;
        if (++sampledFrames === 45) {
          if (slowFrames >= 24) {
            if (minimumQuality) throw Error("Sustained slow rendering at minimum quality");
            minimumQuality = true;
            applySize();
            schedule();
          }
          sampledFrames = slowFrames = 0;
        }
      }
    } catch (error) {
      fail(error);
      return;
    }
    if (playing && onTick) schedule();
  }

  /** Ends the "interacting" state (after 180 ms when low-detail-on-motion is active). */
  function settle() {
    clearTimeout(settleTimer);
    if (!lowDetailOnMotion || minimumQuality) {
      interacting = false;
      return;
    }
    if (interacting && !disposed)
      settleTimer = setTimeout(() => {
        interacting = false;
        schedule();
      }, 180);
  }

  try {
    if (
      scene.version !== 1 ||
      center.length !== 3 ||
      !center.every(Number.isFinite) ||
      !Number.isFinite(scale) ||
      scale <= 0 ||
      !scene.groups.length
    )
      throw Error("Invalid scene");
    applySize();
    renderer = createRenderer(options);
    schedule();
  } catch (error) {
    fail(error);
    return null;
  }

  return {
    resize(newWidth, newHeight, newPixelRatio = pixelRatio) {
      if (disposed) return;
      width = newWidth;
      height = newHeight;
      pixelRatio = newPixelRatio;
      try {
        applySize();
        schedule();
      } catch (error) {
        fail(error);
      }
    },
    setPlayback(on) {
      playing = on;
      lastTick = undefined;
      schedule();
    },
    setVisible(group, visible) {
      if (visible) hiddenGroups.delete(group);
      else hiddenGroups.add(group);
      schedule();
    },
    setMarkers(next) {
      markers = next;
      schedule();
    },
    hitTest,
    touchStart(points) {
      gesture = gestureOf(points);
      tapStart = gesture && !gesture.span ? gesture : undefined;
    },
    touchMove(points) {
      const current = gestureOf(points);
      const previous = gesture;
      gesture = current;
      if (!current || !previous || !!current.span !== !!previous.span) {
        tapStart = undefined;
        return;
      }
      if (tapStart && Math.hypot(current.x - tapStart.x, current.y - tapStart.y) > 6)
        tapStart = undefined;
      const dx = current.x - previous.x;
      const dy = current.y - previous.y;
      if (current.span) {
        // Pinch: zoom about the gesture centre, and pan with it (clip-space offsets).
        const zoom = clamp((camera.zoom * current.span) / previous.span, 0.5, 8);
        const ratio = zoom / camera.zoom;
        camera.x = (2 * current.x) / width - 1 + ratio * (camera.x - ((2 * previous.x) / width - 1));
        camera.y = 1 - (2 * current.y) / height + ratio * (camera.y - (1 - (2 * previous.y) / height));
        camera.zoom = zoom;
      } else {
        camera.yaw -= dx * 0.009;
        camera.pitch = clamp(camera.pitch + dy * 0.009, -Math.PI / 2, Math.PI / 2);
      }
      interacting = true;
      clearTimeout(settleTimer);
      schedule();
    },
    touchEnd(points) {
      const tap = tapStart;
      tapStart = undefined;
      gesture = gestureOf(points);
      if (gesture) return;
      settle();
      if (tap && onSelect) {
        const id = hitTest(tap.x, tap.y);
        if (id !== undefined) onSelect(id);
      }
    },
    touchCancel() {
      gesture = tapStart = undefined;
      settle();
    },
    reset() {
      camera = initialCamera();
      schedule();
    },
    dispose,
  };
}
