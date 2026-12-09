// Model registry for the viewers (ar.js, preview.js, thumbs.js). Every builder has the
// signature (THREE, C, opts) -> THREE.Group in the component's own frame (mm, the
// origin components.json documents for it). C is parts.js's C (all components).
//   buildModel(THREE, C, "unoq", { lod: "low" })
import { buildUnoq } from "./unoq.js?v=1";

// Plain envelope box for components without a detailed model yet (Stage 4 adds them).
// opts.id picks the component; the box spans [0, envelope] in its frame.
export function buildBox(THREE, C, { id, color } = {}) {
  const c = C[id];
  if (!c) throw new Error(`buildBox: unknown component ${id}`);
  const [x, y, z] = c.envelope;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(x, y, z),
    new THREE.MeshStandardMaterial({ color: color || c.render?.color || "#555a60", roughness: 0.7 }));
  mesh.position.set(x / 2, y / 2, z / 2);
  const g = new THREE.Group();
  g.name = id;
  g.userData = { component: id, box: [0, 0, 0, x, y, z] };
  g.add(mesh);
  return g;
}

export const MODELS = { unoq: buildUnoq, driver: buildBox, power_bank: buildBox };

// the model for a component id: its render.recipe, else its kind's entry, else null
export function modelFor(C, id) {
  const c = C[id];
  if (!c) return null;
  const key = c.render?.recipe && MODELS[c.render.recipe] ? c.render.recipe
    : c.kind === "motor_driver" ? "driver" : MODELS[c.kind] ? c.kind : null;
  return key ? MODELS[key] : null;
}

export function buildModel(THREE, C, id, opts = {}) {
  const f = modelFor(C, id);
  return f ? f(THREE, C, { ...opts, id }) : null;
}
