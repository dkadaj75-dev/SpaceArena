import { len3 } from "./math.js";

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Where to point a gun whose rounds take time to arrive.
 *
 * Writes to `out` the unit direction from `from` in which a round leaving now at `speed`
 * meets a target that keeps its velocity, and returns the seconds until it does. Returns
 * `null`, with `out` untouched, when no round lives long enough to get there.
 */
export function leadDirection(
  from: Readonly<Vec3>,
  target: Readonly<Vec3>,
  velocity: Readonly<Vec3>,
  speed: number,
  lifetime: number,
  out: Vec3,
): number | null {
  const x = target.x - from.x;
  const y = target.y - from.y;
  const z = target.z - from.z;
  // |target + velocity·t| = speed·t, a quadratic in t.
  const a = velocity.x * velocity.x + velocity.y * velocity.y + velocity.z * velocity.z - speed * speed;
  const b = 2 * (x * velocity.x + y * velocity.y + z * velocity.z);
  const c = x * x + y * y + z * z;
  let t: number;
  if (Math.abs(a) < 1e-9) {
    if (b >= 0) return null;
    t = -c / b;
  } else {
    const root = b * b - 4 * a * c;
    if (root < 0) return null;
    const near = (-b - Math.sqrt(root)) / (2 * a);
    const far = (-b + Math.sqrt(root)) / (2 * a);
    t = Math.min(near > 0 ? near : Infinity, far > 0 ? far : Infinity);
  }
  if (!(t > 0) || t > lifetime) return null;
  const px = x + velocity.x * t;
  const py = y + velocity.y * t;
  const pz = z + velocity.z * t;
  const length = len3(px, py, pz);
  if (length < 1e-6) return null;
  out.x = px / length;
  out.y = py / length;
  out.z = pz / length;
  return t;
}

/**
 * Whether a pilot whose nose points along `nose` is aiming ahead of the target rather
 * than at it: the nose is nearer to `lead` than to the target itself. This is what makes
 * locked cannon rounds follow the marker, and what lights the marker on the HUD.
 */
export function aimsAhead(nose: Readonly<Vec3>, from: Readonly<Vec3>, target: Readonly<Vec3>, lead: Readonly<Vec3>): boolean {
  const x = target.x - from.x;
  const y = target.y - from.y;
  const z = target.z - from.z;
  const length = len3(x, y, z);
  if (length < 1e-6) return false;
  const atLead = nose.x * lead.x + nose.y * lead.y + nose.z * lead.z;
  const atTarget = (nose.x * x + nose.y * y + nose.z * z) / length;
  return atLead > atTarget;
}

/**
 * Whether a locked round leaving `from` flies ahead of the target instead of at it. If so,
 * `lead` is the unit direction it takes. The sim fires by this, and an online client draws
 * by it, so that what is seen is what was fired.
 */
export function aimAhead(
  nose: Readonly<Vec3>,
  from: Readonly<Vec3>,
  target: Readonly<Vec3>,
  velocity: Readonly<Vec3> | undefined,
  round: Readonly<{ speed: number; lifetime: number }>,
  lead: Vec3,
): boolean {
  return velocity !== undefined
    && leadDirection(from, target, velocity, round.speed, round.lifetime, lead) !== null
    && aimsAhead(nose, from, target, lead);
}
