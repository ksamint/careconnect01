// Mouth scenes (per-patient dentition meshes) and their types.
//
// Each mesh chunk holds two base64 strings of raw-deflate data: `vertices` is
// 10 bytes per vertex (int16 x, y, z + RGBA8 colour), `indices` is uint16
// little-endian, `triangles * 3` of them.

import wangScene from "./models/p_wang.json" with { type: "json" };
import shenScene from "./models/p_shen.json" with { type: "json" };
import linScene from "./models/p_lin.json" with { type: "json" };
import yuScene from "./models/p_yu.json" with { type: "json" };

export type Vec3 = [number, number, number];

export interface MeshChunk {
  vertices: string;
  indices: string;
  triangles: number;
}

export interface MeshGroup {
  name: string;
  parts: number;
  mediumParts: number;
  lowParts: number;
  medium: MeshChunk[];
  low: MeshChunk[];
}

export interface Anchor {
  name: string;
  group: string;
  position: Vec3;
}

export interface MouthScene {
  version: number;
  center: Vec3;
  scale: number;
  groups: MeshGroup[];
  anchors: Anchor[];
}

export const mouthModels: Record<string, MouthScene> = {
  p_wang: wangScene as MouthScene,
  p_shen: shenScene as MouthScene,
  p_lin: linScene as MouthScene,
  p_yu: yuScene as MouthScene,
};
