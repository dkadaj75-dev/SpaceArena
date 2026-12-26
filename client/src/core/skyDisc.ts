import { Color3, Constants, Effect, Mesh, ShaderMaterial, Texture, Vector3, VertexData, type Scene } from "@babylonjs/core";
import type { ArenaRender } from "@space-arena/shared";

const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 world;
uniform mat4 viewProjection;
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = viewProjection * world * vec4(position, 1.0);
  // Behind everything there is, however far away that stands.
  gl_Position.z = gl_Position.w * 0.99999;
}
`;

const FRAGMENT = `
precision highp float;
varying vec2 vUv;
uniform sampler2D disc;
void main() { gl_FragColor = texture2D(disc, vUv); }
`;

/** The picture of a planet or a moon, hung in an arena's sky (`render.skyDisc`). Keep it centred on the camera. */
export function createSkyDisc(scene: Scene, { texture, dir, up, degrees }: NonNullable<ArenaRender["skyDisc"]>, distance: number): Mesh {
  Effect.ShadersStore["skyDiscVertexShader"] ??= VERTEX;
  Effect.ShadersStore["skyDiscFragmentShader"] ??= FRAGMENT;
  const ahead = new Vector3(...dir).normalize();
  const right = Vector3.Cross(ahead, new Vector3(...up)).normalize();
  const top = Vector3.Cross(right, ahead);
  const half = Math.tan((degrees * Math.PI) / 360) * distance;
  const mesh = new Mesh("skyDisc", scene);
  const data = new VertexData();
  data.positions = [[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([x, y]) =>
    ahead.scale(distance).addInPlace(right.scale(x! * half)).addInPlace(top.scale(y! * half)).asArray());
  data.uvs = [0, 0, 1, 0, 1, 1, 0, 1];
  data.indices = [0, 1, 2, 0, 2, 3];
  data.applyToMesh(mesh);
  const material = new ShaderMaterial("mat.skyDisc", scene, "skyDisc", { attributes: ["position", "uv"], uniforms: ["world", "viewProjection"], samplers: ["disc"], needAlphaBlending: true });
  material.setTexture("disc", new Texture(`${import.meta.env.BASE_URL}content/${texture}`, scene));
  material.backFaceCulling = false;
  material.disableDepthWrite = true;
  mesh.material = material;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  // Before anything else that is see-through.
  mesh.alphaIndex = -1;
  return mesh;
}

const STAR_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec4 color;
uniform mat4 world;
uniform mat4 viewProjection;
uniform float pixel;
varying vec3 vColor;
void main() {
  vColor = color.rgb;
  gl_Position = viewProjection * world * vec4(position, 1.0);
  gl_Position.z = gl_Position.w * 0.99999;
  gl_PointSize = max(1.5, color.a * pixel);
}
`;

const STAR_FRAGMENT = `
precision highp float;
varying vec3 vColor;
void main() {
  float r = 2.0 * length(gl_PointCoord - 0.5);
  gl_FragColor = vec4(min(vColor * 2.4 * exp(-5.5 * r * r) * smoothstep(1.0, 0.7, r), 1.0), 1.0);
}
`;

/** An arena's stars, one point each (`render.skyStars`). The same ones every time. Keep them centred on the camera. */
export function createSkyStars(scene: Scene, { count, named }: NonNullable<ArenaRender["skyStars"]>, distance: number): Mesh {
  Effect.ShadersStore["skyStarsVertexShader"] ??= STAR_VERTEX;
  Effect.ShadersStore["skyStarsFragmentShader"] ??= STAR_FRAGMENT;
  let seed = 1610;
  const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const positions: number[] = [];
  const colors: number[] = [];
  const add = (dir: Vector3, color: Color3, size: number): void => {
    positions.push(...dir.normalize().scaleInPlace(distance).asArray());
    colors.push(color.r, color.g, color.b, size);
  };
  for (let i = 0; i < count; i++) {
    const y = 2 * random() - 1;
    const a = random() * 2 * Math.PI;
    const flat = Math.sqrt(1 - y * y);
    // Many faint, few bright; from blue-white to amber.
    const light = Math.min(1, 0.16 / Math.pow(1 - random(), 0.55));
    const warm = random() - 0.45;
    add(new Vector3(Math.cos(a) * flat, y, Math.sin(a) * flat), new Color3(light * (1 + 0.15 * warm), light, light * (1 - 0.35 * warm)), 1.6 + 2.2 * light * light);
  }
  for (const { dir, color, size } of named) add(new Vector3(...dir), Color3.FromHexString(color), size);
  const mesh = new Mesh("skyStars", scene);
  const data = new VertexData();
  data.positions = positions;
  data.colors = colors;
  data.indices = positions.flatMap((_, i) => (i % 3 === 0 ? [i / 3] : []));
  data.applyToMesh(mesh);
  const material = new ShaderMaterial("mat.skyStars", scene, "skyStars", { attributes: ["position", "color"], uniforms: ["world", "viewProjection", "pixel"], needAlphaBlending: true });
  material.pointsCloud = true;
  material.alphaMode = Constants.ALPHA_ADD;
  material.disableDepthWrite = true;
  const engine = scene.getEngine();
  material.onBindObservable.add(() => {
    material.getEffect()?.setFloat("pixel", Math.min(engine.getRenderWidth(), engine.getRenderHeight()) / 720);
  });
  mesh.material = material;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  // Before the disc, which covers them.
  mesh.alphaIndex = -2;
  return mesh;
}
