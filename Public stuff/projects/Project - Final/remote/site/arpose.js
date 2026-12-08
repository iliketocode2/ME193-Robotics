// Marker pose math for the AR view (ar.js). Pure, no DOM: tests/test_ar.mjs.
//
// js-aruco2 finds the printed marker's 4 corners (pixels, y down, order: the
// marker's printed top-left, top-right, bottom-right, bottom-left). POS.Posit
// turns them into R, t in its camera frame (x right, y up, z forward, mm).
// three.js cameras look down -z, so the anchor matrix is S·R·S with
// S = diag(1, 1, -1): the anchor's x runs along the marker's right edge, y
// toward its printed top edge, and z out of the paper toward the camera, so a
// z-up model in mm sits on top of the marker.

// recentre on the image and flip y, as Posit wants
export function centerCorners(corners, W, H) {
  return corners.map((c) => ({ x: c.x - W / 2, y: H / 2 - c.y }));
}

// iPhone main camera: about 69 degrees across the long side of a 4:3 frame
export const FOCAL_FACTOR = 0.73;
export function focalFor(W, H, factor = FOCAL_FACTOR) {
  return factor * Math.max(W, H);
}
export function fovDeg(H, f) {
  return 2 * Math.atan(H / 2 / f) * 180 / Math.PI;
}

// Posit R (3x3 rows), t -> column-major 4x4 for three's Matrix4.fromArray
export function poseToMatrix(R, t) {
  return [
    R[0][0], R[1][0], -R[2][0], 0,
    R[0][1], R[1][1], -R[2][1], 0,
    -R[0][2], -R[1][2], R[2][2], 0,
    t[0], t[1], -t[2], 1,
  ];
}

// ── smoothing: rotation as a quaternion (slerp), position lerped ─────────────
export function matToQuat(m) {           // column-major rotation part -> [x, y, z, w]
  const m00 = m[0], m01 = m[4], m02 = m[8], m10 = m[1], m11 = m[5], m12 = m[9], m20 = m[2], m21 = m[6], m22 = m[10];
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1); w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22); w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22); w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11); w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w);
  return [x / n, y / n, z / n, w / n];
}

export function quatToMat([x, y, z, w], [tx, ty, tz]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    tx, ty, tz, 1,
  ];
}

export function slerp(a, b, k) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const bb = d < 0 ? b.map((v) => -v) : b;
  d = Math.abs(d);
  if (d > 0.9995) {
    const o = a.map((v, i) => v + k * (bb[i] - v));
    const n = Math.hypot(...o);
    return o.map((v) => v / n);
  }
  const th = Math.acos(d), s = Math.sin(th);
  const wa = Math.sin((1 - k) * th) / s, wb = Math.sin(k * th) / s;
  return a.map((v, i) => wa * v + wb * bb[i]);
}

// Blend the last shown pose toward a new one. k = 1 jumps; a big jump (the
// marker reappeared somewhere else) is taken at once instead of sliding across.
export function smooth(prev, next, k = 0.5, jumpMm = 60) {
  if (!prev) return next.slice();
  const dist = Math.hypot(next[12] - prev[12], next[13] - prev[13], next[14] - prev[14]);
  if (dist > jumpMm) return next.slice();
  const q = slerp(matToQuat(prev), matToQuat(next), k);
  const t = [12, 13, 14].map((i) => prev[i] + k * (next[i] - prev[i]));
  return quatToMat(q, t);
}

// A pose is believable if the marker is in front of the camera, not absurdly far,
// and Posit's reprojection error is small.
export function plausible(pose, maxMm = 3000) {
  if (!pose || !pose.bestTranslation) return false;
  const t = pose.bestTranslation;
  return t.every(Number.isFinite) && t[2] > 30 && t[2] < maxMm && Number.isFinite(pose.bestError);
}

// Which of Posit's two answers to use. A flat marker seen small or far has a mirror
// solution (tilted toward vs away from you) that fits almost as well. The marker
// lies on a table, so its normal (the anchor's z) must point UP: `up` is the world's
// up direction in three's camera frame (from the gyro; else the phone's own up,
// [0, 1, 0], which holds when you look down at a table). Then stay with last frame's.
export function choosePose(pose, prevMatrix, up = null) {
  const a = { R: pose.bestRotation, t: pose.bestTranslation, err: pose.bestError };
  const b = { R: pose.alternativeRotation, t: pose.alternativeTranslation, err: pose.alternativeError };
  if (!b.R || !b.t || !Number.isFinite(b.err) || !(b.t[2] > 0)) return a;
  if (!(b.err < Math.max(a.err * 3, 0.5))) return a;          // the mirror fits clearly worse
  if (up) {
    const za = normalOf(a), zb = normalOf(b);
    const da = za[0] * up[0] + za[1] * up[1] + za[2] * up[2], db = zb[0] * up[0] + zb[1] * up[1] + zb[2] * up[2];
    if (Math.abs(da - db) > 0.15) return db > da ? b : a;
  }
  if (!prevMatrix) return a;
  const qa = matToQuat(poseToMatrix(a.R, a.t)), qb = matToQuat(poseToMatrix(b.R, b.t)), qp = matToQuat(prevMatrix);
  const sa = Math.abs(qa[0] * qp[0] + qa[1] * qp[1] + qa[2] * qp[2] + qa[3] * qp[3]);
  const sb = Math.abs(qb[0] * qp[0] + qb[1] * qp[1] + qb[2] * qp[2] + qb[3] * qp[3]);
  return sb > sa ? b : a;
}

// The marker lies on a level table, so its normal is gravity's up. Seen nearly top-down,
// Posit's tilt is the noisiest part of the pose (0.7 px of corner noise -> 10-15 degrees);
// with the gyro's `up`, keep Posit's heading and position and take the tilt from gravity.
// Only when Posit roughly agrees (within maxDeg): a marker taped to a wall stays as seen.
export function levelPose(M, up, maxDeg = 30) {
  const n = Math.hypot(up[0], up[1], up[2]);
  if (!(n > 0)) return M.slice();
  const z = up.map((v) => v / n);
  const zc = [M[8], M[9], M[10]];
  const cos = zc[0] * z[0] + zc[1] * z[1] + zc[2] * z[2];
  if (cos < Math.cos(maxDeg * Math.PI / 180)) return M.slice();
  const xc = [M[0], M[1], M[2]];
  const d = xc[0] * z[0] + xc[1] * z[1] + xc[2] * z[2];
  let x = xc.map((v, i) => v - d * z[i]);
  const xn = Math.hypot(...x);
  if (xn < 1e-6) return M.slice();
  x = x.map((v) => v / xn);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, M[12], M[13], M[14], 1];
}

// the marker's normal (anchor z axis) in three's camera frame
function normalOf(sol) {
  const m = poseToMatrix(sol.R, sol.t);
  return [m[8], m[9], m[10]];
}

// Printed marker: an ArUco MIP 36h12 code. The black square is MARKER_MM wide; the
// SVG from js-aruco2 adds a one-cell white border (10 cells across, 8 of them black).
export const MARKER_ID = 7;
export const MARKER_MM = 80;          // fits on any sheet of paper; readable from ~1 m at 640x480
export function svgWidthMm(blackMm) {
  return blackMm * 10 / 8;
}

// marker.html: which size to draw, and whether to remember it for the AR view.
// ?mm=N (20..250) draws N mm and stores it; without ?mm the page draws the size the AR
// view already uses (stored), or the default, and stores nothing (so a size typed in
// the AR view, or an earlier ?mm, isn't overwritten just by opening the page).
export function markerPageSize(search, stored) {
  const q = new URLSearchParams(search || "").get("mm");
  const asked = q == null || q.trim() === "" ? NaN : Number(q);
  if (Number.isFinite(asked) && asked >= 20 && asked <= 250) return { mm: asked, store: true };
  const s = Number(stored);
  if (stored != null && stored !== "" && Number.isFinite(s) && s >= 10 && s <= 400) return { mm: s, store: false };
  return { mm: MARKER_MM, store: false };
}
