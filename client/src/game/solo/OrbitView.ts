import {
  Color4,
  Constants,
  CubeTexture,
  Effect,
  FreeCamera,
  Material,
  Mesh,
  ShaderMaterial,
  Texture,
  Vector2,
  Vector3,
  Vector4,
  VertexData,
  type Camera,
  type Scene,
} from "@babylonjs/core";
import { createLogger, ORBIT_WORLD, type MissionOrbit, type OrbitPlace, type OrbitSide } from "@space-arena/shared";
import { contentUrl } from "../skinTexture.js";

const log = createLogger("Orbit");

const EARTH_RADIUS_OF_DISTANCE = 6371 / 384400;
const JUPITER_RADIUS_OF_DISTANCE = 71492 / 671000;

interface Craft {
  /** Where it starts, which way it goes (degrees from north), how high, and how far on it is at the start. */
  lon: number;
  lat: number;
  course: number;
  km: number;
  kmPerSec: number;
  lead: number;
}

interface Body {
  /** Kilometres, in axes fixed to the ground: z through the north pole, x through longitude 0. */
  radius: number;
  /** Where the sun is overhead. The ground was lit from here when its pictures were made. */
  sun: { lon: number; lat: number };
  /** Kilometres, black to white in the relief pictures. */
  heights: readonly [number, number];
  craft: readonly Craft[];
}

/** The same numbers as in the tools that made the pictures: `tools/moon-kit/bake.py`, `mars.py` and `europa.py`. */
export const BODIES = {
  moon: {
    radius: 1737.4,
    sun: { lon: 104, lat: 0.3 },
    heights: [-9.2, 10.8],
    craft: [
      { lon: 2, lat: 6, course: 305, km: 90, kmPerSec: 26, lead: 2 },
      { lon: 24, lat: 1, course: 250, km: 60, kmPerSec: 22, lead: 9 },
      { lon: -20, lat: 10, course: 40, km: 160, kmPerSec: 30, lead: 5 },
      { lon: 30, lat: -14, course: 290, km: 240, kmPerSec: 34, lead: 0 },
      { lon: 168, lat: -52, course: 200, km: 70, kmPerSec: 24, lead: 4 },
      { lon: -38, lat: 8, course: 95, km: 120, kmPerSec: 28, lead: 14 },
    ],
  },
  mars: {
    radius: 3396.19,
    sun: { lon: 26, lat: -24 },
    heights: [-8.4, 21.4],
    craft: [
      { lon: -70, lat: 4, course: 118, km: 210, kmPerSec: 40, lead: 3 },
      { lon: -44, lat: -20, course: 300, km: 150, kmPerSec: 34, lead: 6 },
      { lon: -88, lat: -2, course: 80, km: 260, kmPerSec: 38, lead: 0 },
      { lon: -58, lat: -26, course: 330, km: 180, kmPerSec: 30, lead: 9 },
    ],
  },
  europa: {
    radius: 1560.8,
    sun: { lon: 150, lat: 0 },
    // Nothing on it stands out from orbit.
    heights: [-1, 1],
    craft: [
      { lon: 176, lat: 14, course: 268, km: 90, kmPerSec: 20, lead: 2 },
      { lon: 101, lat: 6, course: 282, km: 26, kmPerSec: 9, lead: 3 },
      { lon: 160, lat: -18, course: 300, km: 140, kmPerSec: 24, lead: 7 },
    ],
  },
} as const satisfies Record<string, Body>;
export type BodyName = keyof typeof BODIES;

/** As `VIEWS` in the same tools: what each picture is centred on, and how far it reaches, in degrees. */
export const SIDES: Record<OrbitSide, { lon: number; lat: number; cap: number }> = {
  "far-side": { lon: 163.7, lat: -48, cap: 58 },
  "near-side": { lon: 18, lat: 4, cap: 82 },
  mars: { lon: -56, lat: -8, cap: 80 },
  valles: { lon: -66, lat: -12, cap: 30 },
  europa: { lon: 178, lat: 2, cap: 84 },
  conamara: { lon: 92, lat: 9, cap: 17 },
};
/** What hangs in the sky of each: a picture of it as it is seen from there, north up and already lit. Mars has only its stars. */
const NEIGHBOUR: Partial<Record<BodyName, string>> = { moon: "moon/earth", europa: "europa/jupiter" };
const CRAFT_MAX = Math.max(...Object.values(BODIES).map(({ craft }) => craft.length));
const SKY = "textures/sky/milkyway";

/** Only the opening is drawn while its camera is the active one, and the arena never sees the opening. */
const LAYER = 0x10000000;
/** The shots are composed for a wide picture; a narrower one opens the lens until as much fits across. */
const COMPOSED_ASPECT = 1.6;
/** How long loading may keep the player waiting before the mission starts without the opening. */
const PATIENCE_MS = 12_000;

type SideMaps = Record<"day" | "lights" | "relief" | "tint", Texture>;

export function direction({ lon, lat }: { lon: number; lat: number }): Vector3 {
  const a = (lon * Math.PI) / 180;
  const b = (lat * Math.PI) / 180;
  return new Vector3(Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b));
}

const place = ({ lon, lat, km }: OrbitPlace, radius: number): Vector3 => direction({ lon, lat }).scale(radius + km);
const between = (a: OrbitPlace, b: OrbitPlace, t: number): OrbitPlace => ({
  lon: a.lon + (b.lon - a.lon) * t,
  lat: a.lat + (b.lat - a.lat) * t,
  km: a.km + (b.km - a.km) * t,
});

export interface OrbitPose {
  eye: Vector3;
  forward: Vector3;
  right: Vector3;
  up: Vector3;
  /** Vertical field of view, radians. */
  fov: number;
}

/** Where the camera is `t` (0..1) of the way through a shot. It drifts at an even speed: nothing in orbit starts or stops. */
export function orbitPose(orbit: MissionOrbit, t: number): OrbitPose {
  const { from, to = from, lookAt, lookTo = lookAt, fov, fovTo = fov } = orbit;
  const { radius } = BODIES[ORBIT_WORLD[orbit.side]];
  const eye = place(between(from, to, t), radius);
  const target = place(between(lookAt, lookTo, t), radius);
  const forward = target.subtract(eye).normalize();
  // Level with the ground ahead, or with the planet's own north.
  const sky = orbit.up === "horizon" ? target.clone().normalize() : new Vector3(0, 0, 1);
  const up = sky.subtract(forward.scale(Vector3.Dot(sky, forward))).normalize();
  return { eye, forward, up, right: cross(forward, up), fov: ((fov + (fovTo - fov) * t) * Math.PI) / 180 };
}

/** Right-handed, as maps are; Babylon's own is the same formula. */
const cross = (a: Vector3, b: Vector3): Vector3 => Vector3.Cross(a, b);

/** How far down the lights on the ground are, 0..1, `sec` into a shot in which they fail at each of `at`. */
export function flicker(at: readonly number[], sec: number): number {
  let worst = 0;
  for (const start of at) {
    const since = sec - start;
    if (since < 0 || since > 4) continue;
    // Out at once, back in stutters.
    const back = Math.max(0, since - 0.4);
    worst = Math.max(worst, Math.exp(-back * 1.7) * (0.78 + 0.22 * Math.cos(back * 31)));
  }
  return Math.min(1, worst);
}

/**
 * The Moon, Mars or Europa from high up, for a mission's opening. The ground is the survey of the real one, already lit; the
 * shader finds it for every pixel, raises the mountains on its edge, and adds what is not ground: the lights of the
 * cities, the air of Mars, the Earth in the Moon's sky and Jupiter in Europa's, the stars and the traffic.
 *
 * It has a camera and a layer of its own, so none of the arena is drawn while it shows.
 */
export class OrbitView {
  private readonly camera: FreeCamera;
  private readonly screen: Mesh;
  private readonly material: ShaderMaterial;
  private before: { camera: Camera | null; clear: Color4 } | null = null;
  private side: OrbitSide | null = null;
  private body: Body = BODIES.moon;
  private readonly corner = new Vector2();
  private readonly spot = new Vector4();
  private readonly craft: number[] = new Array<number>(CRAFT_MAX * 4).fill(0);

  private constructor(private readonly scene: Scene, private readonly maps: Map<OrbitSide, SideMaps>, private readonly sky: CubeTexture, private readonly neighbour: Texture | null) {
    this.camera = new FreeCamera("mission.orbit", Vector3.Zero(), scene, false);
    this.camera.layerMask = LAYER;
    Effect.ShadersStore["missionOrbitVertexShader"] = VERTEX;
    Effect.ShadersStore["missionOrbitFragmentShader"] = FRAGMENT;
    this.material = new ShaderMaterial("mission.globe", scene, "missionOrbit", {
      attributes: ["position"],
      uniforms: [
        "eye", "forward", "right", "up", "lens", "pixel", "sun", "centre", "east", "north", "reach", "texel",
        "gloom", "glint", "exposure", "time", "craft", "globe",
      ],
      samplers: ["dayMap", "lightsMap", "reliefMap", "tintMap", "neighbourMap", "skyMap"],
    });
    this.material.backFaceCulling = false;
    this.material.disableDepthWrite = true;
    this.material.depthFunction = Constants.ALWAYS;
    this.material.transparencyMode = Material.MATERIAL_OPAQUE;
    if (neighbour) this.material.setTexture("neighbourMap", neighbour);
    this.material.setTexture("skyMap", sky);
    this.screen = new Mesh("mission.globe", scene);
    const quad = new VertexData();
    quad.positions = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
    quad.indices = [0, 1, 2, 0, 2, 3];
    quad.applyToMesh(this.screen);
    this.screen.material = this.material;
    this.screen.layerMask = LAYER;
    this.screen.alwaysSelectAsActiveMesh = true;
    this.screen.isPickable = false;
    this.screen.doNotSyncBoundingInfo = true;
    this.screen.setEnabled(false);
  }

  /** Fetch every picture `sides` need. Null when one of them does not come, or not in time. */
  static async load(scene: Scene, sides: readonly OrbitSide[], full: boolean): Promise<OrbitView | null> {
    const engine = scene.getEngine();
    if (!engine.isWebGPU && engine.version < 2) return null; // the shader asks for texture gradients
    const made: { dispose: () => void }[] = [];
    let late: ReturnType<typeof setTimeout> | undefined;
    const small = !full || engine.getCaps().maxTextureSize < 4096;
    const waits: Promise<void>[] = [];
    const fetch = (file: string, grey: boolean): Texture => {
      waits.push(new Promise<void>((resolve, reject) => {
        const texture = new Texture(contentUrl(`textures/${file}.webp`), scene, {
          samplingMode: Texture.TRILINEAR_SAMPLINGMODE,
          format: grey ? Constants.TEXTUREFORMAT_R : Constants.TEXTUREFORMAT_RGBA,
          onLoad: () => resolve(),
          onError: (message) => reject(new Error(`${file}: ${message ?? "failed to load"}`)),
        });
        texture.wrapU = texture.wrapV = Texture.CLAMP_ADDRESSMODE;
        texture.anisotropicFilteringLevel = 8;
        made.push(texture);
      }));
      return made.at(-1) as Texture;
    };
    try {
      const maps = new Map(sides.map((side): [OrbitSide, SideMaps] => {
        const files = `${ORBIT_WORLD[side]}/${side}`;
        return [side, {
          day: fetch(small ? `${files}-day-small` : `${files}-day`, true),
          lights: fetch(`${files}-lights`, true),
          relief: fetch(`${files}-relief`, true),
          tint: fetch(`${files}-tint`, false),
        }];
      }));
      // A film stays with one world.
      const seen = NEIGHBOUR[ORBIT_WORLD[sides[0]!]];
      const neighbour = seen ? fetch(seen, false) : null;
      const sky = new CubeTexture(contentUrl(SKY), scene, ["_px", "_py", "_pz", "_nx", "_ny", "_nz"].map((face) => `${face}.webp`));
      made.push(sky);
      const patience = new Promise<never>((_, reject) => {
        late = setTimeout(() => reject(new Error("took too long")), PATIENCE_MS);
      });
      await Promise.race([Promise.all(waits), patience]);
      const view = new OrbitView(scene, maps, sky, neighbour);
      made.push(view);
      view.turnTo(sides[0]!);
      // Compiled now, so that a device that cannot is found out before the film starts rather than by it.
      await Promise.race([view.material.forceCompilationAsync(view.screen), patience]);
      return view;
    } catch (error) {
      log.warn("starting without the opening", { error });
      for (const each of made) each.dispose();
      return null;
    } finally {
      clearTimeout(late);
    }
  }

  /** Draw a shot, `sec` of its `length` seconds in, instead of the arena. */
  show(orbit: MissionOrbit, sec: number, length: number, time: number): void {
    const { scene, material } = this;
    if (!this.before) {
      this.before = { camera: scene.activeCamera, clear: scene.clearColor };
      scene.activeCamera = this.camera;
      scene.clearColor = new Color4(0, 0, 0, 1);
      this.screen.setEnabled(true);
    }
    if (this.side !== orbit.side) this.turnTo(orbit.side);
    const engine = scene.getEngine();
    const height = Math.max(1, engine.getRenderHeight());
    const aspect = engine.getRenderWidth() / height;
    const pose = orbitPose(orbit, Math.min(1, sec / length));
    const tall = Math.tan(pose.fov / 2) * Math.max(1, COMPOSED_ASPECT / aspect);
    material.setVector3("eye", pose.eye);
    material.setVector3("forward", pose.forward);
    material.setVector3("right", pose.right);
    material.setVector3("up", pose.up);
    material.setVector2("lens", this.corner.set(tall * aspect, tall));
    material.setFloat("pixel", (2 * tall) / height);
    material.setFloat("time", time % 64);
    material.setFloat("gloom", flicker(orbit.flickerSec ?? [], sec));
    material.setFloat("exposure", orbit.exposure);
    const { glint } = orbit;
    const lit = glint && sec > glint.atSec ? Math.min(1, (sec - glint.atSec) / 2.5) * (0.8 + 0.2 * Math.sin(sec * 9) * Math.sin(sec * 3.7)) : 0;
    const spot = direction(glint ?? this.body.sun);
    material.setVector4("glint", this.spot.set(spot.x, spot.y, spot.z, lit));
    this.placeCraft(pose, tall, time);
    material.setArray4("craft", this.craft);
  }

  /** Give the picture back to the arena. */
  hide(): void {
    if (!this.before) return;
    this.scene.activeCamera = this.before.camera;
    this.scene.clearColor = this.before.clear;
    this.before = null;
    this.screen.setEnabled(false);
  }

  private turnTo(side: OrbitSide): void {
    const { material } = this;
    const maps = this.maps.get(side);
    if (!maps) return;
    this.side = side;
    const { cap } = SIDES[side];
    this.body = BODIES[ORBIT_WORLD[side]];
    const { radius, heights, sun } = this.body;
    // The unused sampler still has to be given something.
    if (!this.neighbour) material.setTexture("neighbourMap", maps.tint);
    material.setVector4("globe", new Vector4(radius, heights[0], heights[1], Object.keys(BODIES).indexOf(ORBIT_WORLD[side])));
    material.setVector3("sun", direction(sun));
    const centre = direction(SIDES[side]);
    const east = cross(new Vector3(0, 0, 1), centre).normalize();
    const reach = 2 * Math.sin((cap * Math.PI) / 360);
    material.setVector3("centre", centre);
    material.setVector3("east", east);
    material.setVector3("north", cross(centre, east));
    material.setFloat("reach", reach);
    material.setTexture("dayMap", maps.day);
    material.setTexture("lightsMap", maps.lights);
    material.setTexture("reliefMap", maps.relief);
    material.setTexture("tintMap", maps.tint);
  }

  /** Where each ship is in the picture: across and up from its middle, then its size and how bright. */
  private placeCraft({ eye, forward, right, up }: OrbitPose, tall: number, time: number): void {
    const { craft, radius } = this.body;
    this.craft.fill(0);
    craft.forEach(({ lon, lat, course, km, kmPerSec, lead }, i) => {
      const start = direction({ lon, lat });
      const east = cross(new Vector3(0, 0, 1), start).normalize();
      const north = cross(start, east);
      const turn = (course * Math.PI) / 180;
      const along = east.scale(Math.sin(turn)).addInPlace(north.scale(Math.cos(turn)));
      const angle = ((time + lead) * kmPerSec) / radius;
      const at = start.scale(Math.cos(angle)).addInPlace(along.scale(Math.sin(angle))).scaleInPlace(radius + km);
      const ray = at.subtract(eye);
      const depth = Vector3.Dot(ray, forward);
      // Behind the globe: its line to the camera goes through the ground first.
      const reach = -Vector3.Dot(eye, ray) / ray.lengthSquared();
      const hidden = reach < 1 && eye.add(ray.scale(reach)).length() < radius;
      const seen = depth > 0 && !hidden ? 1 : 0;
      this.craft[i * 4] = Vector3.Dot(ray, right) / (depth * tall);
      this.craft[i * 4 + 1] = Vector3.Dot(ray, up) / (depth * tall);
      this.craft[i * 4 + 2] = 1400 / Math.max(400, depth);
      this.craft[i * 4 + 3] = seen * (0.75 + 0.25 * Math.sin(time * 2.1 + i * 2));
    });
  }

  dispose(): void {
    this.hide();
    this.screen.dispose();
    this.material.dispose();
    this.camera.dispose();
    this.sky.dispose();
    this.neighbour?.dispose();
    for (const side of this.maps.values()) for (const map of Object.values(side)) map.dispose();
  }
}

const VERTEX = `
precision highp float;
attribute vec3 position;
varying vec2 vAt;
void main(void) {
  vAt = position.xy;
  gl_Position = vec4(position.xy, 0.5, 1.0);
}`;

const FRAGMENT = `
precision highp float;
varying vec2 vAt;
uniform vec3 eye;
uniform vec3 forward;
uniform vec3 right;
uniform vec3 up;
uniform vec2 lens;
uniform float pixel;
uniform vec3 sun;
uniform vec3 centre;
uniform vec3 east;
uniform vec3 north;
uniform float reach;
uniform float gloom;
uniform vec4 glint;
uniform float exposure;
uniform float time;
uniform vec4 craft[${CRAFT_MAX}];
/** Radius, lowest and highest ground in km, and which world this is. */
uniform vec4 globe;
uniform sampler2D dayMap;
uniform sampler2D lightsMap;
uniform sampler2D reliefMap;
uniform sampler2D tintMap;
uniform sampler2D neighbourMap;
uniform samplerCube skyMap;

#define R globe.x
#define LOW globe.y
#define HIGH globe.z
#define MARS (abs(globe.w - 1.0) < 0.5)
#define EUROPA (globe.w > 1.5)
/** How fast the air of Mars thins with height, km, and the dust in it. */
const float AIR = 13.0;
const vec3 DUST = vec3(0.86, 0.52, 0.30);
const float EARTH = ${EARTH_RADIUS_OF_DISTANCE.toFixed(6)};
const float JUPITER = ${JUPITER_RADIUS_OF_DISTANCE.toFixed(6)};

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

/** Lambert's equal-area map, the one the pictures were drawn in. */
vec2 mapAt(vec3 n) {
  float k = sqrt(2.0 / (1.0 + max(-0.98, dot(n, centre))));
  return 0.5 + 0.5 * k * vec2(dot(n, east), dot(n, north)) / reach;
}

float heightAt(vec3 p) {
  return mix(LOW, HIGH, textureLod(reliefMap, mapAt(normalize(p)), 0.0).r);
}

/** How many pixels a dot takes on this screen, so that a small one is not crowded and a large one not empty. */
float dotSize() { return max(0.7, 2.0 * lens.y / pixel / 900.0); }

/** One star at most in each cell of a grid laid over the sky; as sharp as the screen. */
float stars(vec3 d, float cells, float share) {
  vec3 a = abs(d);
  vec2 at = a.x > a.y && a.x > a.z ? d.yz / a.x : a.y > a.z ? d.xz / a.y : d.xy / a.z;
  float face = a.x > a.y && a.x > a.z ? step(0.0, d.x) : a.y > a.z ? 2.0 + step(0.0, d.y) : 4.0 + step(0.0, d.z);
  vec2 cell = floor(at * cells) + face * 211.0 + 509.0;
  float luck = hash(cell);
  if (luck > share) return 0.0;
  vec2 spot = 0.1 + 0.8 * vec2(hash(cell + 7.7), hash(cell + 19.1));
  float away = length(fract(at * cells) - spot) / cells / pixel / dotSize();
  float bright = pow(hash(cell + 3.3), 9.0);
  return exp(-away * away * 1.4) * (0.035 + 1.1 * bright) * min(1.0, lens.y / pixel / 380.0);
}

vec3 space(vec3 d) {
  vec3 colour = textureLod(skyMap, d.xzy, 0.0).rgb;
  colour = pow(colour, vec3(2.2));
  colour = mix(vec3(dot(colour, vec3(0.3, 0.5, 0.2))), colour, 0.22) * 0.03;
  float s = stars(d, 38.0, 0.30) + stars(d.zxy, 90.0, 0.22) * 0.4;
  colour += s * mix(vec3(1.0, 0.86, 0.72), vec3(0.75, 0.86, 1.0), hash(floor(d.xy * 60.0)));
  if (d.x > 0.9 && EUROPA) {
    // The planet it goes round, twenty-four times as wide as the Moon is from the Earth.
    vec2 disc = vec2(-d.y, d.z) / d.x / JUPITER;
    vec4 giant = textureLod(neighbourMap, 0.5 + 0.5 * disc / 1.02, max(0.0, log2(pixel / JUPITER * 502.0)));
    if (max(abs(disc.x), abs(disc.y)) < 1.02) colour = mix(colour, pow(giant.rgb, vec3(2.2)) * 0.92, giant.a);
    colour += vec3(1.0, 0.86, 0.70) * 0.012 * exp(-max(0.0, length(disc) - 0.9) * 2.2);
  }
  if (d.x > 0.9 && globe.w < 0.5) {
    vec2 disc = vec2(-d.y, d.z) / d.x / EARTH;
    float out_ = length(disc);
    float edge = pixel / EARTH;
    float cover = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, out_);
    vec3 earth = pow(textureLod(neighbourMap, 0.5 + 0.5 * disc / 1.04, max(0.0, log2(pixel / EARTH * 246.0))).rgb, vec3(2.0)) * 1.5;
    float lit = smoothstep(-0.35, 0.8, dot(disc, vec2(-sun.y, sun.z)) / max(out_, 0.001));
    colour = mix(colour, earth, cover);
    // The air, seen edge on, and what the lens makes of something this bright.
    float glow = length(disc - 0.45 * vec2(-sun.y, sun.z));
    colour += vec3(0.20, 0.46, 1.0) * (0.55 * lit * exp(-abs(out_ - 1.0) * 26.0) + 0.045 * exp(-glow * 1.5));
  }
  return colour;
}

vec3 ground(vec3 p, vec3 ray, float far) {
  vec3 n = normalize(p);
  vec2 uv = mapAt(n);
  // How much ground one pixel covers, which near the edge is a long thin strip.
  float foot = far * pixel;
  float slant = min(-0.06, dot(ray, n));
  float k = foot / R * 0.5 / reach * sqrt(2.0 / (1.0 + dot(n, centre)));
  vec3 across = right - ray * dot(right, n) / slant;
  vec3 along = up - ray * dot(up, n) / slant;
  vec2 dx = k * vec2(dot(across, east), dot(across, north));
  vec2 dy = k * vec2(dot(along, east), dot(along, north));
  float day = textureGrad(dayMap, uv, dx, dy).r;
  day = day * day * day * 1.25;
  // Sunlight, with a hard film's contrast; and where it does not reach, the pale blue light of the Earth.
  float sunlit = smoothstep(0.006, 0.03, day);
  day = mix(day * 1.7, 0.46 * pow(day / 0.46, 1.32), sunlit);
  vec3 tint = textureLod(tintMap, uv, 0.0).rgb;
  vec3 colour = globe.w > 0.5 ? day * tint * 4.0 : day * (1.0 + (tint - 0.5) * 0.8) * mix(vec3(0.52, 0.72, 1.0), vec3(1.0, 0.96, 0.90), sunlit);

  float lamps = textureGrad(lightsMap, uv, dx, dy).r;
  float halo = textureLod(lightsMap, uv, 3.2).r;
  vec2 block = floor(uv * 260.0);
  float whim = hash(block);
  float power = 1.0 - gloom * step(0.12, whim + 0.3 * gloom);
  vec3 lamp = mix(vec3(1.0, 0.62, 0.28), vec3(0.95, 0.93, 1.0), step(0.72, whim));
  if (glint.w > 0.0) {
    float km = length(n - glint.xyz) * R;
    colour += glint.w * (2.4 * exp(-km * km / 90.0) * vec3(0.92, 0.80, 1.0) + 0.30 * exp(-km / 30.0) * vec3(0.52, 0.26, 1.0));
  }
  return colour + power * (lamps * lamps * 2.2 * lamp + halo * halo * 0.5 * vec3(1.0, 0.56, 0.25));
}

void main(void) {
  vec3 ray = normalize(forward + vAt.x * lens.x * right + vAt.y * lens.y * up);
  float b = dot(eye, ray);
  float close = sqrt(max(0.0, dot(eye, eye) - b * b));
  vec3 colour = vec3(0.0);
  float cover = 0.0;
  if (b < 0.0 && close < R + HIGH - b * pixel) {
    float far = 0.0;
    if (close < R - 40.0) {
      // Straight at the ground. Twice, because the first answer says how high it is there.
      far = -b - sqrt(R * R - close * close);
      for (int i = 0; i < 2; i++) {
        float r = R + heightAt(eye + ray * far);
        far = -b - sqrt(max(0.0, r * r - close * close));
      }
      cover = 1.0;
    } else {
      // Along the edge: walk until a mountain is in the way.
      float top = R + HIGH;
      float reachIn = sqrt(max(0.0, top * top - close * close));
      float floorIn = close < R + LOW ? sqrt((R + LOW) * (R + LOW) - close * close) : -reachIn;
      float start = -b - reachIn;
      float stop = -b - floorIn;
      float stride = (stop - start) / 36.0;
      float miss = 1e6;
      float last = start;
      far = -1.0;
      float best = -b;
      for (int i = 1; i <= 36; i++) {
        float s = start + stride * float(i);
        vec3 p = eye + ray * s;
        float gap = length(p) - R - heightAt(p);
        if (gap < miss) { miss = gap; best = s; }
        if (gap < 0.0) { far = s; break; }
        last = s;
      }
      if (far > 0.0) {
        for (int i = 0; i < 5; i++) {
          float half_ = 0.5 * (last + far);
          vec3 p = eye + ray * half_;
          if (length(p) - R - heightAt(p) < 0.0) far = half_; else last = half_;
        }
        cover = 1.0;
      } else {
        // Nothing was: how nearly, for a smooth edge.
        for (int i = 0; i < 4; i++) {
          stride *= 0.5;
          vec3 before = eye + ray * (best - stride);
          vec3 after = eye + ray * (best + stride);
          float gapBefore = length(before) - R - heightAt(before);
          float gapAfter = length(after) - R - heightAt(after);
          if (gapBefore < miss) { miss = gapBefore; best -= stride; }
          else if (gapAfter < miss) { miss = gapAfter; best += stride; }
        }
        far = best;
        cover = 1.0 - clamp(miss / (best * pixel), 0.0, 1.0);
      }
    }
    if (cover > 0.0) colour = ground(eye + ray * far, ray, far);
    // Through the dust: a little of it from straight above, a great deal along the ground.
    if (MARS && cover > 0.0) {
      vec3 n = normalize(eye + ray * far);
      float thick = 1.0 - exp(-0.030 / max(0.035, -dot(ray, n)) * exp(-max(0.0, heightAt(eye + ray * far)) / AIR));
      float lit = smoothstep(-0.10, 0.42, dot(n, sun));
      colour = colour * (1.0 - 0.8 * thick) + DUST * 0.42 * lit * thick;
    }
  }
  if (cover < 1.0) colour = mix(space(ray), colour, cover);
  if (MARS && b < 0.0) {
    // Past the edge: the same dust against black, and over it the thin blue of ice clouds.
    float high = close - R;
    vec3 n = normalize(eye - ray * b);
    float lit = smoothstep(-0.16, 0.35, dot(n, sun));
    float wide = max(AIR * 1.3, -b * pixel * 1.2);
    float over = exp(-max(0.0, high) / wide) * (1.0 - cover) * smoothstep(-20.0, 0.0, high);
    colour += lit * (DUST * 0.55 * over + vec3(0.30, 0.42, 0.62) * 0.30 * exp(-abs(high - 38.0) / max(9.0, -b * pixel)) * (1.0 - cover));
  }

  // Ships: a drive flare and nothing else, at this distance.
  float aspect = lens.x / lens.y;
  for (int i = 0; i < ${CRAFT_MAX}; i++) {
    vec2 off = (vec2(vAt.x * aspect, vAt.y) - craft[i].xy) * lens.y / pixel / 1.3 / dotSize();
    float d2 = dot(off, off) / (craft[i].z * craft[i].z + 0.4);
    colour += craft[i].w * (exp(-d2 * 1.1) * vec3(1.6, 1.75, 2.0) + 0.05 * exp(-d2 * 0.03) * vec3(0.5, 0.75, 1.3));
  }

  // The camera: film's shoulder, a darker rim, and grain to keep the night side from banding.
  float rim = dot(vAt * vec2(0.78, 0.62), vAt * vec2(0.78, 0.62));
  colour *= 1.0 - 0.34 * rim * rim;
  colour *= 1.12 * exposure;
  colour = clamp((colour * (2.51 * colour + 0.03)) / (colour * (2.43 * colour + 0.59) + 0.14), 0.0, 1.0);
  colour = pow(colour, vec3(1.0 / 2.2));
  colour += (hash(gl_FragCoord.xy + fract(time) * 517.0) - 0.5) * 0.022;
  gl_FragColor = vec4(colour, 1.0);
}`;
