import { Constants, Effect, MeshBuilder, ShaderMaterial, Vector3, type Mesh, type Scene, type TransformNode } from "@babylonjs/core";

/** Hits that can ring on the field at once. */
const HITS = 4;

const VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 worldViewProjection;
varying vec3 vDir;
varying vec3 vPos;
void main() {
  vDir = position;
  vPos = (world * vec4(position, 1.0)).xyz;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

const FRAGMENT = `
precision highp float;
varying vec3 vDir;
varying vec3 vPos;
uniform vec3 eye;
uniform float time;
uniform float integrity;
uniform float gone;
uniform vec4 hits[${HITS}];
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// Distance to the nearest edge of a hexagon tiling, and which cell this is.
vec3 hexagon(vec2 p) {
  const vec2 s = vec2(1.0, 1.7320508);
  vec4 c = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - c.xy * s, p - (c.zw + 0.5) * s);
  vec4 cell = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, c.xy) : vec4(h.zw, c.zw + 0.5);
  vec2 q = abs(cell.xy);
  return vec3(0.5 - max(dot(q, s * 0.5), q.x), cell.zw);
}
void main() {
  vec3 n = normalize(vDir);
  float rim = 1.0 - abs(dot(n, normalize(eye - vPos)));
  // The top half of a sphere unrolled from its pole: no seam where anyone looks.
  vec2 flatDir = n.xz / max(length(n.xz), 1e-3) * acos(clamp(n.y, -1.0, 1.0));
  vec3 hex = hexagon(flatDir * 9.0);
  float edge = smoothstep(0.055, 0.0, hex.x);
  float lit = 0.0, ring = 0.0;
  for (int i = 0; i < ${HITS}; i++) {
    float age = hits[i].w;
    float away = acos(clamp(dot(n, hits[i].xyz), -1.0, 1.0));
    lit += exp(-away * away * 26.0) * exp(-age * 3.2);
    ring += exp(-pow((away - age * 1.5) / 0.05, 2.0)) * exp(-age * 2.6);
  }
  float weak = 1.0 - integrity;
  float shiver = weak * weak * step(0.86, hash(hex.yz + floor(time * 9.0)));
  float glow = pow(rim, 5.0) * 0.30 + edge * pow(rim, 2.0) * 0.10;
  glow += lit * (0.35 + 0.9 * edge) + ring * (0.10 + 0.5 * edge) + shiver * 0.16;
  vec3 col = mix(vec3(0.20, 0.52, 1.0), vec3(1.0, 0.24, 0.14), smoothstep(0.35, 0.85, weak)) * glow;
  // Going down: cell by cell, each one flaring as it fails.
  float left = hash(hex.yz) - gone * 1.15;
  col = left < 0.0 ? vec3(0.0) : col + vec3(1.0, 0.75, 0.5) * smoothstep(0.14, 0.0, left) * step(0.001, gone) * 0.9;
  gl_FragColor = vec4(col, 0.0);
}
`;

/** Seconds the field takes to come apart. */
const COLLAPSE_SEC = 1.1;

/**
 * The field round the reactor: nearly invisible until something hits it, redder
 * and less steady as it weakens. It is as wide as the target the sim shoots at,
 * so beams stop where the player can see why.
 */
export class ContainmentField {
  private readonly mesh: Mesh;
  private readonly material: ShaderMaterial;
  /** xyz = direction of the hit from the centre, w = seconds since. */
  private readonly hits = new Array<number>(HITS * 4).fill(99);
  private next = 0;
  private time = 0;
  private gone = 0;

  constructor(scene: Scene, private readonly node: TransformNode, radius: number) {
    const store = Effect.ShadersStore;
    store["containmentVertexShader"] = VERTEX;
    store["containmentFragmentShader"] = FRAGMENT;
    this.mesh = MeshBuilder.CreateSphere("mission.field", { diameter: 2, segments: 32 }, scene);
    this.mesh.parent = node;
    this.mesh.scaling.setAll(radius);
    this.mesh.isPickable = false;
    this.material = new ShaderMaterial("mission.field", scene, "containment", {
      attributes: ["position"],
      uniforms: ["world", "worldViewProjection", "eye", "time", "integrity", "gone", "hits"],
      needAlphaBlending: true,
    });
    // Premultiplied with no alpha of its own: it only ever adds light.
    this.material.alphaMode = Constants.ALPHA_PREMULTIPLIED;
    this.material.backFaceCulling = false;
    this.material.disableDepthWrite = true;
    this.mesh.material = this.material;
  }

  hit(at: { x: number; y: number; z: number }): void {
    const from = this.node.position;
    const dir = new Vector3(at.x - from.x, at.y - from.y, at.z - from.z).normalize();
    this.hits.splice(this.next * 4, 4, dir.x, dir.y, dir.z, 0);
    this.next = (this.next + 1) % HITS;
  }

  update(dt: number, eye: Vector3, integrity: number): void {
    this.time += dt;
    for (let i = 3; i < this.hits.length; i += 4) this.hits[i]! += dt;
    if (integrity <= 0) this.gone = Math.min(1, this.gone + dt / COLLAPSE_SEC);
    this.mesh.setEnabled(this.gone < 1);
    this.material.setVector3("eye", eye);
    this.material.setFloat("time", this.time);
    this.material.setFloat("integrity", integrity);
    this.material.setFloat("gone", this.gone);
    this.material.setArray4("hits", this.hits);
  }

  dispose(): void {
    this.mesh.dispose(false, true);
  }
}
