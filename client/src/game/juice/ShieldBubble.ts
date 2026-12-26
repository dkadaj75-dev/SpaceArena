import {
  Color3,
  Constants,
  DirectionalLight,
  GlowLayer,
  Matrix,
  MeshBuilder,
  ShaderMaterial,
  Vector3,
  Vector4,
  type Mesh,
  type Scene,
  type TransformNode,
} from "@babylonjs/core";
import {
  shieldBubbleColorOf,
  shieldImpactFlare,
  shieldRipplePose,
  type ShieldRippleSettings,
  type ViewRelation,
} from "./juiceSettings.js";
import {
  advanceShieldAnim,
  initialShieldAnim,
  panelBounceWeight,
  panelPose,
  phaseAlphaScale,
  shieldAnimMoving,
  shieldAnimVisible,
  shieldBounce,
  shieldSweepLight,
  type PanelPose,
  type ShieldAnimState,
} from "./shieldAnim.js";
import { layoutFor, panelBasis, type ShieldPanel } from "./shieldPanels.js";

/** `world0..3` is the panel's own matrix, so what it moves is still in the ship's frame. */
const VERTEX = `
precision highp float;
attribute vec3 position;
#include<instancesDeclaration>
uniform mat4 viewProjection;
varying vec2 vCorner;
varying vec3 vShell;
varying vec3 vNormal;
varying vec3 vFace;
varying vec3 vPos;
void main() {
  #include<instancesVertex>
  vec4 at = finalWorld * vec4(position, 1.0);
  vCorner = position.xy;
  vShell = (mat4(world0, world1, world2, world3) * vec4(position, 1.0)).xyz;
  vNormal = mat3(world) * vShell;
  vFace = mat3(finalWorld) * vec3(0.0, 0.0, 1.0);
  vPos = at.xyz;
  gl_Position = viewProjection * at;
}
`;

/**
 * Glass: next to nothing where it is looked straight through, a rim where the shell
 * curves away, a thin line round every panel, and light only where a shot lands,
 * running out from there. `look`: alpha at rest, alpha of a hit, how fresh the hit is
 * (1 to 0), and the light on panels in flight (1 to 0).
 */
const FRAGMENT = `
precision highp float;
varying vec2 vCorner;
varying vec3 vShell;
varying vec3 vNormal;
varying vec3 vFace;
varying vec3 vPos;
uniform vec3 eye, tint, hit, sun;
uniform vec4 look;
uniform float glass;
void main() {
  vec2 q = abs(vCorner);
  float edge = max(q.y, q.x * 0.866 + q.y * 0.5) / 0.866;
  float wide = fwidth(edge);
  float line = smoothstep(0.93 - wide, 0.93 + wide, edge);
  vec3 toEye = normalize(eye - vPos);
  float rim = pow(1.0 - abs(dot(normalize(vNormal), toEye)), 3.0);
  float a = look.x * (0.08 + 0.45 * line + rim) + look.w * look.y * (0.15 + 0.6 * line);
  float glint = pow(max(dot(reflect(-toEye, normalize(vFace)), sun), 0.0), 48.0) * glass;
  float lit = 0.35 * look.z * line;
  if (dot(hit, hit) > 0.5) {
    float turn = acos(clamp(dot(normalize(vShell), hit), -1.0, 1.0));
    float ring = (turn - (1.0 - look.z) * 1.9) / 0.2;
    lit = look.z * (1.1 * exp(-turn * turn * 7.0) + 0.7 * exp(-ring * ring)) * (0.45 + 0.75 * line);
  }
  a = clamp(a + look.y * lit + 0.25 * glint, 0.0, 0.85);
  gl_FragColor = vec4(mix(tint, vec3(1.0), clamp(0.12 + 0.55 * lit + glint, 0.0, 1.0)) * a, a * 0.55);
}
`;

/**
 * ROADMAP §10 5.7 — the shield shell: a bubble of HEXAGONAL PANELS that flies
 * out of a ship to raise, flies back to lower, and blows apart when the
 * reservoir is shot flat (owner rework 2026-08-23; it used to be one plain
 * translucent sphere). Equipped is not running: see
 * {@link import("@space-arena/shared").shieldShellUp}, which the rig calls, for
 * why the module's state is half the test.
 *
 * One mesh per ship, owned by that ship's
 * {@link import("../ShipSocketRig.js").ShipSocketRig}, built lazily on the first
 * shield-up so ships that never run a shield never pay for it. All ~120 panels
 * of that shell are THIN INSTANCES of a single hexagon: one draw call per
 * shield, one shared vertex buffer, and — because a shell sitting at rest is
 * geometrically static ({@link shieldAnimMoving}) — no per-frame vertex traffic
 * at all except while it is assembling, shattering or ringing from a hit.
 *
 * What drives how it reads is unchanged: WHOSE it is ({@link setRelation}) and
 * WHETHER IT IS BEING SHOT ({@link impact}). It is glass
 * (owner 2026-12-26, "more transparent"): all but clear at rest, and a hit lights
 * the panels around it instead of turning the whole shell white.
 */
export class ShieldBubble {
  private mesh: Mesh | null = null;
  private material: ShaderMaterial | null = null;
  private settings: ShieldRippleSettings;
  private panels: ShieldPanel[];
  /** Thin-instance matrices, `panels.length * 16` floats, rewritten in place. */
  private matrices: Float32Array;
  private elapsedMs = 0;
  private readonly anim: ShieldAnimState = initialShieldAnim();
  private relation: ViewRelation = "friendly";
  /**
   * Render time since the last absorb, or `Infinity` for "no impact on record"
   * — the state a bubble starts in and returns to whenever its shield drops.
   */
  private msSinceImpact = Number.POSITIVE_INFINITY;
  /** Ship-local unit direction the last absorb came in on; zero = unknown. */
  private readonly impactDir = new Vector3();
  /** Scratch, reused every panel of every frame. */
  private readonly pose: PanelPose = { radial: 0, scale: 0, spinRad: 0 };
  private readonly basis = { tx: 0, ty: 0, tz: 0, bx: 0, by: 0, bz: 0 };
  private readonly invWorld = new Matrix();
  /** The material holds on to these two, so writing them is all it takes. */
  private readonly tint = new Color3();
  private readonly look = new Vector4();

  constructor(
    private readonly scene: Scene,
    private readonly parent: TransformNode,
    /** Ship collider radius — the bubble is a multiple of this. */
    private readonly radius: number,
    settings: ShieldRippleSettings,
    private readonly name = "shield",
    /**
     * The active tier's particle budget, reused as the shell's panel budget —
     * one dial for "how much decoration is this machine willing to draw" (see
     * {@link import("./shieldPanels.js").shieldPanelCount}).
     */
    private readonly budgetMultiplier = 1,
  ) {
    this.settings = settings;
    this.panels = layoutFor(settings, budgetMultiplier);
    this.matrices = new Float32Array(this.panels.length * 16);
  }

  /** Re-apply theme knobs (hot-reload). Hides the bubble if it was turned off. */
  setSettings(settings: ShieldRippleSettings): void {
    const relaid = settings.panelCount !== this.settings.panelCount || settings.panelOverlap !== this.settings.panelOverlap;
    this.settings = settings;
    if (!settings.enabled && this.mesh) {
      this.anim.phase = "down";
      this.anim.elapsedMs = 0;
      this.mesh.setEnabled(false);
      return;
    }
    if (relaid) {
      // A retuned panel count is a different shell: drop the mesh so the next
      // shield-up rebuilds it, rather than trying to grow a buffer under a live
      // animation.
      this.panels = layoutFor(settings, this.budgetMultiplier);
      this.matrices = new Float32Array(this.panels.length * 16);
      this.disposeMesh();
    }
    this.applyTint();
  }

  /**
   * Paint this bubble for the side its ship flies for. Cheap to call every
   * frame: a relation that did not change touches no Babylon state, so the
   * caller can simply re-assert it rather than track team changes itself.
   */
  setRelation(relation: ViewRelation): void {
    if (relation === this.relation) return;
    this.relation = relation;
    this.applyTint();
  }

  /**
   * An absorb landed on this ship — flash the shell's colour and kick its
   * elastic wobble. The idle pose is deliberately near-transparent, so this is
   * what tells that a shot was stopped.
   *
   * Pass the WORLD point the hit landed on when the event carried one
   * (`damage`/`shieldAbsorb` do since 2026-08-23) and the wobble concentrates
   * there; without it the whole shell rings evenly, which is the honest reading
   * for a hit whose direction nobody knows.
   *
   * Safe to call while the shield is down or the bubble disabled; the flare is
   * only ever read by a frame that is already drawing.
   */
  impact(worldX?: number, worldY?: number, worldZ?: number): void {
    this.msSinceImpact = 0;
    if (worldX === undefined || worldY === undefined || worldZ === undefined || !this.mesh?.isEnabled(false)) {
      this.impactDir.setAll(0);
      return;
    }
    // Panel normals live in the shell's local frame, so the incoming direction
    // has to be brought into it — the ship is turning under the hit.
    this.mesh.computeWorldMatrix(true);
    this.mesh.getWorldMatrix().invertToRef(this.invWorld);
    Vector3.TransformCoordinatesFromFloatsToRef(worldX, worldY, worldZ, this.invWorld, this.impactDir);
    const len = this.impactDir.length();
    if (len > 1e-4) this.impactDir.scaleInPlace(1 / len);
    else this.impactDir.setAll(0);
  }

  /**
   * Drive the shell for one frame. `shieldUp` comes from the ship snapshot (a
   * DEPLOYED shield module with a live absorb reservoir) and `broken` says which
   * way a shield that just went down went out — see
   * {@link import("./shieldAnim.js").shieldBrokenBy}. The ripple clock resets on
   * each rise so every shield-up starts from the same point in the cycle.
   *
   * A shell nobody can see (`seen` false) goes on living and is only not drawn:
   * a ship that comes into view with its shield up has it up, and does not raise
   * it again.
   */
  update(shieldUp: boolean, dtMs: number, broken = false, seen = true): void {
    if (!this.settings.enabled) return;
    const wasDown = this.anim.phase === "down";
    advanceShieldAnim(this.anim, shieldUp, broken, dtMs, this.settings);
    if (!shieldAnimVisible(this.anim)) {
      if (!wasDown) {
        this.elapsedMs = 0;
        // A collapsed shield forgets its last hit, so the bubble that comes
        // back when the reservoir recharges starts dark instead of inheriting
        // a flare from the volley that broke it.
        this.msSinceImpact = Number.POSITIVE_INFINITY;
        this.impactDir.setAll(0);
        this.mesh?.setEnabled(false);
      }
      return;
    }
    if (wasDown) this.elapsedMs = 0;
    this.elapsedMs += dtMs;
    // Note the ordering against `impact()`: events drain before the frame
    // renders, so a hit registered this frame is already `dtMs` old here. That
    // is honest — it IS one frame of render time old — and keeps the flare
    // monotonically decaying rather than holding its peak for two frames.
    this.msSinceImpact += dtMs;
    if (!seen) {
      this.mesh?.setEnabled(false);
      return;
    }
    const mesh = this.ensureMesh();
    // Enable on "visible but disabled", NOT on "was down": a hot-reload that
    // relays the panels (`setSettings`) disposes the mesh mid-flight and
    // `ensureMesh` hands back a fresh, DISABLED one with all-zero matrices. Keyed
    // on `wasDown`, a shell that was up through the relayout stayed invisible
    // until a full down/up cycle. The fresh buffer also has to be written once
    // even if the shell is sitting at rest, or every panel stays collapsed —
    // hence `rebuilt` forcing the write below. The ripple clock reset above
    // stays keyed on `wasDown`: a relayout is not a new rise.
    const rebuilt = !mesh.isEnabled(false);
    if (rebuilt) mesh.setEnabled(true);
    // Its light is its own: bloomed, a shell this clear turns into a coloured fog.
    // Asked every frame because the layer is made anew when the quality changes.
    for (const layer of this.scene.effectLayers) if (layer instanceof GlowLayer) layer.addExcludedMesh(mesh);
    const ripple = shieldRipplePose(this.elapsedMs, this.settings, this.msSinceImpact);
    mesh.scaling.setAll(this.radius * ripple.scale);
    const bounce = shieldBounce(this.msSinceImpact, this.settings);
    const fade = phaseAlphaScale(this.anim, this.settings);
    this.look.set(
      ripple.alpha * fade,
      this.settings.impactAlpha * fade,
      shieldImpactFlare(this.msSinceImpact, this.settings.impactDecayMs),
      shieldSweepLight(this.anim, this.settings),
    );
    if (rebuilt || shieldAnimMoving(this.anim, Math.abs(bounce))) this.writePanels(mesh, bounce);
  }

  /** Whether the bubble is currently shown (dev probe / tests). */
  get isVisible(): boolean {
    return shieldAnimVisible(this.anim);
  }

  /** What the shell is drawn with: its colour, how opaque it is at rest, and how fresh the last hit is. */
  get shown(): { tint: Color3; alpha: number; flare: number } {
    return { tint: this.tint, alpha: this.look.x, flare: this.look.z };
  }

  /** Which beat of raise/hold/lower/shatter the shell is on (dev probe / tests). */
  get phase(): ShieldAnimState["phase"] {
    return this.anim.phase;
  }

  /** Which side this bubble is painted for (dev probe / tests). */
  get shownRelation(): ViewRelation {
    return this.relation;
  }

  /** Panels in this shell after the quality tier had its say (dev probe / tests). */
  get panelCount(): number {
    return this.panels.length;
  }

  dispose(): void {
    this.disposeMesh();
  }

  /**
   * Rewrite every panel's thin-instance matrix. Local space is the UNIT sphere —
   * the mesh node carries the bubble radius — so a panel is `basis × scale`
   * placed at `normal × radial`, spun about its own normal by the animation.
   */
  private writePanels(mesh: Mesh, bounce: number): void {
    const m = this.matrices;
    const focused = this.impactDir.lengthSquared() > 0.5;
    for (let i = 0; i < this.panels.length; i++) {
      const panel = this.panels[i]!;
      // Weight the wobble toward the shot: a hit on the nose must not visibly
      // move the panels behind the engines.
      const dot = focused
        ? panel.nx * this.impactDir.x + panel.ny * this.impactDir.y + panel.nz * this.impactDir.z
        : 1;
      panelPose(panel, this.anim, this.settings, bounce * panelBounceWeight(dot, this.settings), this.pose);
      const o = i * 16;
      if (this.pose.scale <= 0) {
        // Collapsed to nothing rather than branch-free-skipped: a stale matrix
        // would leave last frame's panel hanging in space.
        m[o + 0] = 0; m[o + 1] = 0; m[o + 2] = 0; m[o + 3] = 0;
        m[o + 4] = 0; m[o + 5] = 0; m[o + 6] = 0; m[o + 7] = 0;
        m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = 0; m[o + 11] = 0;
        m[o + 12] = 0; m[o + 13] = 0; m[o + 14] = 0; m[o + 15] = 1;
        continue;
      }
      panelBasis(panel, this.basis);
      const s = panel.radius * this.pose.scale;
      const cos = Math.cos(this.pose.spinRad) * s;
      const sin = Math.sin(this.pose.spinRad) * s;
      // Row-major world matrix (Babylon transforms row vectors): rows 0/1 are
      // the hexagon's in-plane axes, row 2 its outward normal.
      m[o + 0] = this.basis.tx * cos + this.basis.bx * sin;
      m[o + 1] = this.basis.ty * cos + this.basis.by * sin;
      m[o + 2] = this.basis.tz * cos + this.basis.bz * sin;
      m[o + 3] = 0;
      m[o + 4] = -this.basis.tx * sin + this.basis.bx * cos;
      m[o + 5] = -this.basis.ty * sin + this.basis.by * cos;
      m[o + 6] = -this.basis.tz * sin + this.basis.bz * cos;
      m[o + 7] = 0;
      m[o + 8] = panel.nx * s;
      m[o + 9] = panel.ny * s;
      m[o + 10] = panel.nz * s;
      m[o + 11] = 0;
      m[o + 12] = panel.nx * this.pose.radial;
      m[o + 13] = panel.ny * this.pose.radial;
      m[o + 14] = panel.nz * this.pose.radial;
      m[o + 15] = 1;
    }
    mesh.thinInstanceBufferUpdated("matrix");
  }

  private ensureMesh(): Mesh {
    if (this.mesh) return this.mesh;
    const material = new ShaderMaterial(`mat.shieldbubble.${this.name}`, this.scene, { vertexSource: VERTEX, fragmentSource: FRAGMENT }, {
      attributes: ["position"],
      uniforms: ["world", "viewProjection", "eye", "tint", "hit", "sun", "look", "glass"],
      needAlphaBlending: true,
    });
    material.alphaMode = Constants.ALPHA_PREMULTIPLIED;
    // A shattered panel tumbles through its own back face, and the far side of the shell shows its inside.
    material.backFaceCulling = false;
    material.disableDepthWrite = true;
    this.applyTint();
    const sun = this.scene.lights.find((light): light is DirectionalLight => light instanceof DirectionalLight);
    material
      .setColor3("tint", this.tint)
      .setVector4("look", this.look)
      .setVector3("hit", this.impactDir)
      .setVector3("sun", sun ? sun.direction.scale(-1).normalize() : Vector3.Up())
      .setFloat("glass", this.settings.reflectivity);
    material.onBindObservable.add(() => {
      const camera = this.scene.activeCamera;
      if (camera) material.getEffect()?.setVector3("eye", camera.globalPosition);
    });

    // ONE hexagon, instanced ~120 times. `tessellation: 6` is literally a hexagon.
    const mesh = MeshBuilder.CreateDisc(`shieldbubble.${this.name}`, { radius: 1, tessellation: 6 }, this.scene);
    mesh.material = material;
    mesh.isPickable = false;
    mesh.parent = this.parent;
    // Babylon would measure all the panels again on every move of the ship. Told not to,
    // it leaves the bounds in the middle of the arena, and the shell is drawn only while
    // that is in view. Whether it can be seen is for the caller to say, see `update`.
    mesh.doNotSyncBoundingInfo = true;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.thinInstanceSetBuffer("matrix", this.matrices, 16, false);
    mesh.thinInstanceCount = this.panels.length;
    mesh.setEnabled(false);
    this.mesh = mesh;
    this.material = material;
    return mesh;
  }

  private applyTint(): void {
    writeHexColor(shieldBubbleColorOf(this.relation, this.settings), this.tint);
    this.material?.setFloat("glass", this.settings.reflectivity);
  }

  private disposeMesh(): void {
    this.material?.dispose();
    this.mesh?.dispose();
    this.material = null;
    this.mesh = null;
  }
}

/** Parse `#rrggbb` into an existing colour, falling back to the shield blue. */
function writeHexColor(hex: string, out: Color3): void {
  try {
    const parsed = Color3.FromHexString(hex);
    out.set(parsed.r, parsed.g, parsed.b);
  } catch {
    out.set(0.34, 0.85, 1);
  }
}
