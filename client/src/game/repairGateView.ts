import { Constants, Mesh, MeshBuilder, ShaderMaterial, TransformNode, Vector3, type Scene } from "@babylonjs/core";
import type { Snapshot } from "@space-arena/shared";
import { findShip } from "./snapshotLookup.js";

/**
 * The working part of a repair gate: the film stretched across its opening, and
 * the shell of light that goes over a ship while it is mended. The ring itself
 * is a prop like any other.
 *
 * One shader draws both. Ready, the film glows and drifts; spent, it is a faint
 * ghost whose rim fills like a clock until it is ready again.
 */
const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
uniform mat4 world;
uniform mat4 viewProjection;
varying vec3 vAt;
varying vec3 vNormal;
varying vec3 vWorld;
void main() {
  vAt = position;
  vNormal = normalize(mat3(world) * normal);
  vec4 p = world * vec4(position, 1.0);
  vWorld = p.xyz;
  gl_Position = viewProjection * p;
}
`;

const FRAGMENT = `
precision highp float;
varying vec3 vAt;
varying vec3 vNormal;
varying vec3 vWorld;
uniform vec3 eye;
uniform float time;
uniform float charge;
uniform float busy;
uniform float shell;
void main() {
  vec3 tint = vec3(0.16, 1.0, 0.72);
  float light;
  if (shell > 0.5) {
    float rim = pow(1.0 - abs(dot(normalize(eye - vWorld), vNormal)), 2.5);
    float band = pow(0.5 + 0.5 * sin(vAt.y * 9.0 - time * 14.0), 14.0);
    light = (rim * 0.55 + band * 0.6) * busy;
  } else {
    float r = length(vAt.xy);
    float a = atan(vAt.y, vAt.x);
    float ready = max(step(0.999, charge), busy);
    float drift = sin(a * 3.0 + r * 7.0 - time * 1.1) * sin(a * 5.0 - r * 11.0 + time * 0.7);
    float ripple = pow(0.5 + 0.5 * sin(r * 26.0 - time * (3.0 + 9.0 * busy)), 6.0);
    float film = (0.10 + 0.10 * drift + 0.16 * ripple) * (0.25 + 0.75 * r * r);
    float rim = smoothstep(0.86, 0.97, r) * smoothstep(1.0, 0.985, r);
    float clock = step((a + 3.14159) / 6.28319, charge);
    light = film * mix(0.12, 1.0 + 1.6 * busy, ready) + rim * mix(0.12 + 0.55 * clock, 0.9, ready);
    light *= smoothstep(1.0, 0.99, r);
  }
  gl_FragColor = vec4(tint * light + vec3(light * light * 0.35), light);
}
`;

interface GateView {
  film: Mesh;
  shell: Mesh;
  /** Eased toward 1 while the gate is mending someone. */
  busy: number;
}

export interface RepairGateViews {
  sync(prev: Snapshot, cur: Snapshot, alpha: number, frameDtMs: number): void;
  dispose(): void;
}

export function createRepairGateViews(scene: Scene, viewRoot: TransformNode): RepairGateViews {
  const views: GateView[] = [];
  let time = 0;

  const sheet = (name: string, mesh: Mesh, shell: boolean): Mesh => {
    const material = new ShaderMaterial(name, scene, { vertexSource: VERTEX, fragmentSource: FRAGMENT }, {
      attributes: ["position", "normal"],
      uniforms: ["world", "viewProjection", "eye", "time", "charge", "busy", "shell"],
      needAlphaBlending: true,
    });
    material.alphaMode = Constants.ALPHA_ADD;
    material.backFaceCulling = false;
    material.disableDepthWrite = true;
    material.setFloat("shell", shell ? 1 : 0);
    mesh.material = material;
    mesh.isPickable = false;
    mesh.parent = viewRoot;
    return mesh;
  };

  return {
    sync(prev, cur, alpha, frameDtMs): void {
      const gates = cur.repairGates;
      if (!gates) return;
      time = (time + frameDtMs / 1000) % 1000;
      gates.forEach((gate, i) => {
        let view = views[i];
        if (!view) {
          const film = sheet(`repairFilm.${i}`, MeshBuilder.CreateDisc(`repairFilm.${i}`, { radius: 1, tessellation: 40 }, scene), false);
          film.position.set(gate.pos.x, gate.pos.y, gate.pos.z);
          film.rotation.y = Math.PI / 2 - gate.heading;
          film.scaling.setAll(gate.radius * 1.06);
          const shell = sheet(`repairShell.${i}`, MeshBuilder.CreateSphere(`repairShell.${i}`, { diameter: 2, segments: 12 }, scene), true);
          view = views[i] = { film, shell, busy: 0 };
        }
        view.busy += ((gate.patientId === null ? 0 : 1) - view.busy) * (1 - Math.exp(-frameDtMs / 90));
        const eye = scene.activeCamera?.globalPosition ?? Vector3.ZeroReadOnly;
        for (const mesh of [view.film, view.shell]) {
          const material = mesh.material as ShaderMaterial;
          material.setVector3("eye", eye).setFloat("time", time).setFloat("charge", gate.charge).setFloat("busy", view.busy);
        }
        const ship = gate.patientId === null ? null : findShip(cur, gate.patientId);
        view.shell.setEnabled(ship !== null);
        if (!ship) return;
        const from = findShip(prev, ship.id)?.pos ?? ship.pos;
        view.shell.position.set(from.x + (ship.pos.x - from.x) * alpha, from.y + (ship.pos.y - from.y) * alpha, from.z + (ship.pos.z - from.z) * alpha);
        view.shell.scaling.setAll((ship.colliderRadius ?? 4) * 1.35);
      });
    },

    dispose(): void {
      for (const { film, shell } of views) {
        for (const mesh of [film, shell]) mesh.dispose(false, true);
      }
      views.length = 0;
    },
  };
}
