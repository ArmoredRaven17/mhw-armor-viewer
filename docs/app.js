// The MHW Armor Viewer, a basic first version (Raven, 2026-12-05: "Now, let's make an basic Armor viewer"). One figure:
// a hunter in MH World's own armour pieces, face, eye lenses and hairstyle, in the game's own motions (2026-12-06) or the
// bind pose. MHW's shading is not decoded, so it draws under generic lighting (render/piece.js). Not read yet, so not
// offered: the armour colours (pigment), weapons and the Guild Card -- their panels are hidden or
// say so.
//
// Forked from the MHFU Armor Viewer's app.js (2026-12-05) on THE SHARED VIEWER BASE (docs/base; the plan:
// C:\Coding Repos\VIEWER-BASE-PLAN.md): the render core and the UI -- Hunter Slots, Armor Pieces, Hunter, the Lighting,
// Camera and Effects panels, the camera bar, capture and Save / Open -- are the base's. This file is MHW's: its data
// (docs/adapter.js maps it for the base), the innerwear under an empty slot, the session and set shapes. The weapon,
// stance code of the MHFU app is kept (it runs on empty lists) for the day those are read.
//
// Data (scripts/build_viewer.py, from MHW-Extract\tools\convert_armor.py; see armor.json `_about`):
//   armor.json      the game's armour table (names, the model each gender draws, rarity), every piece (its glb and the
//                   bone id of each skin joint), the faces, eye lenses and hairstyles, the innerwear
//   models/<g>, models/hair   one glb per piece, each skinned to the player skeleton by MOD3 bone id
import * as THREE from 'three';
import { createStage } from './base/render/stage.js';
import { createFx } from './base/render/fx.js';
import { initAssets, loadJson, loader, bust, poseCache } from './base/render/assets.js';
import { setBiasUnitsPerStep } from './base/render/material.js';
import { PoseDriver } from './base/render/pose.js';
import { playerBone, gidBonesOf } from './base/render/skeleton.js';
import { createFloorGrid } from './base/render/grid.js';
import { loadPiece, releasePiece, restoreBind, dyeShow } from './render/piece.js?v=7';
import * as adapter from './adapter.js?v=7';
import { createLightingPanel } from './base/ui/lighting-panel.js';
import { createEffectsPanel } from './base/ui/effects-panel.js';
import { createGuildPanel } from './base/ui/guild-panel.js';
import { createArmorPanel } from './base/ui/armor-panel.js';
import { createHunterPanel } from './base/ui/hunter-panel.js';
import { createWeaponPanel, orderClasses } from './base/ui/weapon-panel.js';
import { createPigment } from './base/ui/pigment.js';
import { createColourRows } from './base/ui/colour-rows.js';
import { createSaveOpen } from './base/ui/save-open.js';
import { createAnimationPanel } from './base/ui/animation-panel.js';
import { createCameraBar } from './base/ui/camera-bar.js';
import { createCapture } from './base/ui/capture.js';
import { createCameraPanel } from './base/ui/camera-panel.js';

// the game this viewer shows, for the shared base (docs/game.js)
const GAME = window.VIEWER_GAME;
// the Weapon panel's class rows (game.weaponRows: no weapons in this version)
const weaponPanel = createWeaponPanel(GAME, {});
// the adapter (docs/adapter.js) reads the app's objects through these, lazily: set before anything asks it
adapter.setApp({ get DATA(){ return DATA; }, get WEAPONS(){ return WEAPONS; }, get state(){ return state; }, worn: slot => worn(slot),
                 hairHex: () => colourNow('hair'),
                 get FACE_EDIT(){ return FACE_EDIT; } });

// the page's test hooks; base/ui/capture.js hangs its own on it when it is built, so it exists from the start
window.__view = {};
const errEl = document.getElementById('err');
const errors = [];
window.__errors = errors;
function noteError(msg){ errors.push(String(msg)); errEl.textContent = String(msg); }
addEventListener('error', e => noteError('ERROR: ' + e.message));
addEventListener('unhandledrejection', e => noteError('ERROR: ' + ((e.reason && e.reason.message) || e.reason)));

const DATA = await loadJson('armor.json');
// THE HUNTER'S COLOURS (armor.json `colors`, scripts/build_viewer.py build_colors): the game's skin tone map, each skin
// albedo's reference tone and the creator's Color Presets. The map's pixels are read once, for the Skin Tone row.
const COLORS = DATA.colors || null;
const SKIN_MAP = COLORS ? await new Promise(res => {
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0);
    res({ img, w: cv.width, h: cv.height, data: cx.getImageData(0, 0, cv.width, cv.height).data });
  };
  img.onerror = () => res(null);
  img.src = bust(COLORS.skin.map);
}) : null;
// THE CHARACTER CREATOR'S FACE SHAPES (face_edit.json, MHW-Extract\tools\convert_face_edit.py): per gender, for each of
// the creator's five shape lists -- Face (the outline), Brow Type, Eyes, Nose, Mouth -- the local position of that part's
// face bones for each type. A page without the file shows the face as modelled and no type rows.
const FACE_EDIT = await loadJson('face_edit.json').catch(() => null);
// part key -> [the hunter's state field, the Hunter panel's select]
const FACE_PARTS = { face: ['face', 'faceStyle'], brow: ['brow', 'browType'], eyes: ['eyes', 'eyesType'],
                     nose: ['nose', 'noseType'], mouth: ['mouth', 'mouthType'] };
// NO WEAPONS in this version: the MHFU app's weapon code runs on empty lists (its panel is hidden below)
const WEAPONS = { classes: [], weapons: {}, models: {} };
const SLOTS = DATA.slots;                            // helm, body, arm, wst, leg

const MARGIN = 1.25;
const viewport = document.getElementById('viewport');
const stage = createStage(viewport, { margin: MARGIN });
const { renderer, scene, camera, controls, world } = stage;
const head = stage.lights.head;     // the headlight; the render loop keeps it on the camera
initAssets(renderer);
// post-processing (base/render/fx.js), switched in only when an effect is on: with every effect off the frame is the
// plain renderer.render
const fx = createFx(renderer, scene);
const SCENE = null;                  // GU's dev scene runs (?scene=); this app has none

let restoring = true;                // the boot fires the same handlers; nothing saves until it is done

// ---- Lighting and Effects: the shared base's panels ------------------------------------------------------------------
const lightPanel = createLightingPanel(GAME, { stage, scene, camera: () => camera, onChange: () => saveState() });
let fxFocusLive = 0, fxFocusTick = 0;
const fxPanel = createEffectsPanel(GAME, { fx: () => fx, focusLive: () => fxFocusLive, onChange: () => saveState() });

// ---- the camera bar's icons ------------------------------------------------------------------------------------------
const ICON = {
  orbit:  '<circle cx="12" cy="12" r="3.2"/><ellipse cx="12" cy="12" rx="9.6" ry="4.3" transform="rotate(-30 12 12)"/>',
  pan:    '<path d="M12 3.5v17M3.5 12h17M12 3.5 9.6 6M12 3.5 14.4 6M12 20.5 9.6 18M12 20.5 14.4 18M3.5 12 6 9.6M3.5 12 6 14.4M20.5 12 18 9.6M20.5 12 18 14.4"/>',
  camera: '<path d="M3.5 8.6h3.2L8.2 6.5h7.6l1.5 2.1h3.2v10.4H3.5V8.6Z"/><circle cx="12" cy="13.6" r="3.3"/>',
  rec:    '<circle cx="12" cy="12" r="5.6" fill="currentColor" stroke="none"/>',
  stop:   '<rect x="7" y="7" width="10" height="10" rx="1.6" fill="currentColor" stroke="none"/>',
  check:  '<path d="m5 12.6 4.6 4.6L19 7.4"/>',
  eye:    '<path d="M2.5 12c2.4-4 5.6-6 9.5-6s7.1 2 9.5 6c-2.4 4-5.6 6-9.5 6s-7.1-2-9.5-6Z"/><circle cx="12" cy="12" r="3"/>'
};
function setIcon(btn, key){ btn.querySelector('svg').innerHTML = ICON[key]; }
function setLabel(btn, label, tip){ btn.setAttribute('aria-label', label); btn.title = label + ': ' + tip; }

// ---- pose ----------------------------------------------------------------------------------------------------------------
// The game's own motions (armor.json poses: the hm\common lists), played on an off-screen proxy and copied to every piece
// by bone id each frame (base/render/pose.js), as the MHFU and GU Armor Viewers play theirs.
//   THE PROXY is the gender's RIG (poses/rig_<g>.glb: the innerwear body's skeleton, the one model that carries every
// bone the motions drive), its nodes named "<id>:<id>" with an "_s" leaf, as every piece's are. No mesh is skinned to
// all of it, so the base's skin-indexed lookup is handed a mesh-free skinned rig over its leaves (the MHFU app's way).
//   THE CLIPS are one file per motion list, shared by both genders (the two bodies list their bones in a different
// order, so the files name bones by id): the list's animations are bound to the rig of the gender shown, by name.
//   THE TRAVEL is on the clips' node "reference" (LMT bone 0xFFFFFFFF), held at the origin so the hunter stays in frame
// (the base's holdReference, as the MHW Monster Viewer); the base's own anchors (the root bone's x / z, the lowest bone
// on the rest ground) run as they do for GU's motions.
const leafGid = name => {                 // three.js names "20:20_s" "2020_s": the halves are the bone id
  const m = /^(\d+)_s$/.exec(name || ''), d = m && m[1];
  return d && d.length % 2 === 0 && d.slice(0, d.length / 2) === d.slice(d.length / 2) ? +d.slice(0, d.length / 2) : null;
};
class MhwPoseDriver extends PoseDriver {
  async play(entry, opt){
    const key = entry.file + '#' + entry.rig;
    if (!poseCache.get(key)){
      let rig = poseCache.get('rig:' + entry.rig);
      if (!rig){
        const g = await loader.loadAsync(bust(entry.rig));
        const leaves = [];
        g.scene.traverse(o => { const k = leafGid(o.name); if (k !== null) leaves.push([k, o]); });
        leaves.sort((a, b) => a[0] - b[0]);
        const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
        g.scene.add(mesh); g.scene.updateMatrixWorld(true);
        mesh.bind(new THREE.Skeleton(leaves.map(x => x[1])));
        rig = { scene: g.scene, joints: leaves.map(x => ({ gid: x[0], leaf: true })), bind: [] };
        g.scene.traverse(o => rig.bind.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]));
        poseCache.set('rig:' + entry.rig, rig);
      }
      let anim = poseCache.get('anim:' + entry.file);
      if (!anim){ anim = await loader.loadAsync(bust(entry.file)); poseCache.set('anim:' + entry.file, anim); }
      poseCache.set(key, { scene: rig.scene, animations: anim.animations, userData: { bind: rig.bind, joints: rig.joints } });
    }
    const g = poseCache.get(key);
    return super.play(Object.assign({}, entry, { file: key }),
                      Object.assign({ holdReference: true }, opt, { joints: g.userData.joints }));
  }
}
const pose = new MhwPoseDriver({ frame: world, onError: msg => noteError(msg) });
const mounted = {};                       // helm/body/arm/wst/leg/face/hair -> root
function activeMounts(){ return Object.values(mounted); }

// ---- the camera (base/ui/camera-panel.js) ----------------------------------------------------------------------------
const camPanel = createCameraPanel(GAME, {
  get SCENE(){ return SCENE; },
  get activeMounts(){ return activeMounts; },
  get camera(){ return camera; },
  get controls(){ return controls; },
  get figure(){ return 'hunter'; },
  get figureBounds(){ return figureBounds; },
  get fitPlanes(){ return fitPlanes; },
  get fitRenderer(){ return fitRenderer; },
  get fx(){ return fx; },
  get fxPanel(){ return fxPanel; },
  get head(){ return head; },
  get paintSpin(){ return camBar.paintSpin; },
  get playerBone(){ return playerBone; },
  get pose(){ return pose; },
  get renderer(){ return renderer; },
  get restoring(){ return restoring; },
  get saveState(){ return saveState; },
  get setIcon(){ return setIcon; },
  get setLabel(){ return setLabel; },
  get viewport(){ return viewport; },
  get world(){ return world; },
});
const { FLY_SPEED, applyCameraState, applyLens, cameraState, figureCenter, fly, focalOfSlider, focusDistance, leaveFly,
        lensCamera, lensEdit, lensFileState, paintCamMode, paintFlySpeed, paintOrbitLock, setCamMode, setFaceLock,
        setFlySpeed, setFocal, setFov, speedOfSlider, stepFly, viewDistance } = camPanel;

function fitRenderer(){
  stage.fit();
  const sz = renderer.getSize(new THREE.Vector2());
  fx.setSize(sz.x, sz.y, renderer.getPixelRatio(), camPanel.lensState);
}
// THE ONE RENDER ENTRY for the loop, the Screenshot button and the recorder: the composer when an effect is on, the
// plain render through the lens's camera otherwise
const _aniso = new THREE.Vector2(1, 1);
function renderFrame(t){
  camPanel.frameNo++;
  const cam = lensCamera();
  plateUpdate(cam);
  const dof = fxPanel.state.dof;
  const following = fx.active && dof.on && dof.follow;
  const focus = following ? focusDistance(t !== undefined) : dof.focus;
  fxFocusLive = focus;
  _aniso.set(camPanel.lensState.type === 'anamorphic' ? 1 / camPanel.lensState.squeeze : 1, 1);
  fx.feed({ time: t === undefined ? performance.now() / 1000 : t,
            mask: document.documentElement.classList.contains('chroma'), aspect: camera.aspect,
            focus, near: cam.near, far: cam.far, ortho: !!cam.isOrthographicCamera, aniso: _aniso });
  if (following && ((++fxFocusTick) % 15) === 0) fxPanel.paintFocusLive();
  if (fx.active) fx.render(cam); else renderer.render(scene, cam);
}

// ---- framing ------------------------------------------------------------------------------------------------------------
// Under a clip a skinned mesh keeps its rest bounds, so the pose driver's own bounds -- the union of the whole loop --
// and its body centre win where it has them.
function figureBounds(){
  const objs = activeMounts();
  if (!objs.length) return null;
  const box = new THREE.Box3();
  if (pose.bounds && !pose.bounds.isEmpty()) box.copy(pose.bounds);
  else objs.forEach(o => box.expandByObject(o));
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3());
  const c = box.getCenter(new THREE.Vector3());
  if (pose.center) c.copy(pose.center);
  return { box, size, c };
}
function frameAll(){
  if (camPanel.camMode === 'fly') leaveFly({ keepTarget: true });   // Fit to View is an orbit view
  const fb = figureBounds();
  if (!fb) return;
  const { box, size, c } = fb;
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const reachY = Math.max(box.max.y - c.y, c.y - box.min.y) * 2;
  const reachX = Math.max(box.max.x - c.x, c.x - box.min.x) * 2;
  const dist = Math.max((Math.max(size.y, reachY) * 0.5) / Math.tan(vFov / 2),
                        (Math.max(size.x, reachX) * 0.5) / Math.tan(vFov / 2) / camera.aspect) * MARGIN + size.z * 0.5;
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(0, 0, dist));
  fitPlanes(dist);
  camera.updateProjectionMatrix(); controls.update();
}
document.getElementById('fitBtn').onclick = () => frameAll();
// The clip planes follow the camera's distance every frame (GU's)
function fitPlanes(dist){
  if (!(dist > 0)) dist = viewDistance();
  const near = Math.min(dist / 4, Math.max(1e-4, dist * dist / 4194));
  const far = Math.max(50, dist * 20);
  if (Math.abs(near - camera.near) > near * 0.02 || Math.abs(far - camera.far) > far * 0.02){
    camera.near = near; camera.far = far; camera.updateProjectionMatrix();
  }
}
// the base material's depth-bias steps (no MHW material uses them: kept so the base's materials draw as in the other
// viewers)
const BIAS_STEP_M = 0.0005;
function updateDepthBias(){
  const dist = viewDistance();
  let lsb;
  if (camPanel.lensState.type === 'ortho'){ const rc = lensCamera(); lsb = (rc.far - rc.near) / 16777216; }
  else lsb = dist * dist / camera.near / 16777216;
  if (lsb > 0) setBiasUnitsPerStep(BIAS_STEP_M / lsb);
}

// ---- the floor grid (base/render/grid.js), a camera bar toggle -----------------------------------------------------
// The floor is where the figure's soles are: the lowest point of its meshes as they stand (GU's rule)
const floorAt = { key: null, y: 0, centre: new THREE.Vector3(), reach: 1 };
function figureFloor(){
  const roots = activeMounts();
  const clip = pose.action ? pose.action.getClip() : null;
  const key = [pose.ground, clip ? clip.uuid : ''].concat(roots.map(r => r.uuid)).join('|');
  if (key === floorAt.key) return floorAt;
  const box = new THREE.Box3(), v = new THREE.Vector3();
  for (const root of roots) root.traverse(o => {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
    for (let p = o; p; p = p.parent) if (!p.visible) return;
    const n = o.geometry.attributes.position.count;
    for (let i = 0; i < n; i += 2){ o.getVertexPosition(i, v); box.expandByPoint(v.applyMatrix4(o.matrixWorld)); }
  });
  if (box.isEmpty()) return floorAt;
  floorAt.key = key;
  floorAt.y = box.min.y;
  box.getCenter(floorAt.centre);
  floorAt.reach = 0.5 * Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
  return floorAt;
}
const floorGrid = createFloorGrid({ scene, floor: () => figureFloor().y,
                                    centre: out => out.copy(figureFloor().centre), reach: () => figureFloor().reach });

// ---- the camera bar and the Camera panel's controls (base/ui/camera-bar.js) ----------------------------------------
const camBar = createCameraBar(GAME, {
  get FLY_SPEED(){ return FLY_SPEED; },
  get SCENE(){ return SCENE; },
  get applyLens(){ return applyLens; },
  get camPanel(){ return camPanel; },
  get controls(){ return controls; },
  get floorGrid(){ return floorGrid; },
  get focalOfSlider(){ return focalOfSlider; },
  get fxPanel(){ return fxPanel; },
  get lensEdit(){ return lensEdit; },
  get paintCamMode(){ return paintCamMode; },
  get saveState(){ return saveState; },
  get setCamMode(){ return setCamMode; },
  get setFaceLock(){ return setFaceLock; },
  get setFlySpeed(){ return setFlySpeed; },
  get setFocal(){ return setFocal; },
  get setLabel(){ return setLabel; },
  get speedOfSlider(){ return speedOfSlider; },
});
// no pointer lock (a touch device): the first-person camera is not offered
if (!('requestPointerLock' in document.body)){
  document.getElementById('flyBtn').hidden = true;
  document.querySelector('#camMode option[value=fly]').disabled = true;
}

// ---- what is worn -------------------------------------------------------------------------------------------------------
const LS_KEY = 'mhw-armor-viewer';
const clone = o => JSON.parse(JSON.stringify(o));
const hexRGB = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const isHex = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

// THE WEAPON CLASSES: weapons.json's (each model's class is the game's, BOOT 0x089785A8), in GU's Guild Card order, each
// with its motion pack (the class's own list, wNN: armor.json poses, labelled by class) -- the Stance list and the
// stances file
const packOf = name => { const P = (DATA.poses.f || []).find(x => x.label === name); return P ? P.id : null; };
const W_CLASSES = orderClasses(WEAPONS.classes.filter(n => (WEAPONS.weapons[n] || []).length).map(n => ({ name: n, key: packOf(n) })),
                               adapter.classNameOf);
const wClass = name => W_CLASSES.find(c => c.name === name) || null;

// A slot holds an ARMOUR RECORD id (armor.json: the record index + 1; 0 = nothing). A PIGMENT ROW is the shared base's
// (its colour for the worn piece's dye-able region, or 'default' = the game's own). cloth: the innerwear an empty slot shows (0 alpha, 1 beta).
// THE POSE: { list, clip } ('' = Bind Pose).
// THE WEAPON: the MHFU app's shape, kept empty.
const PIG_DEFAULT = { helm: 'default', body: 'default', arm: 'default', wst: 'default', leg: 'default' };
// THE COLOURS (col): one per Hunter panel colour row, null = Default (the creator's first preset) or '#rrggbb'. skinXY: the
// Skin Tone's place on the game's skin tone map, [x, y] bytes as the game holds it, while the tone was picked there.
const COLOUR_PARTS = ['skin', 'hair', 'eyeR', 'eyeL'];
const DEFAULTS = { g: 'f', type: 'all', helm: 0, body: 0, arm: 0, wst: 0, leg: 0, face: 0, hair: 0, cloth: 0,
                   brow: 0, eyes: 0, nose: 0, mouth: 0,
                   col: { skin: null, hair: null, eyeR: null, eyeL: null }, skinXY: null,
                   lash: null,          // Eyelash Length 0 / 1 / 2; null = the creator's first preset's (lashNow)
                   pig: clone(PIG_DEFAULT), pigDev: [null, null, null, null, null],
                   pose: { list: '', clip: '' },
                   weapon: { cls: '', model: '', drawn: false, stance: '', attach: '' } };
function pigRowOf(v){
  if (v && typeof v === 'object' && typeof v.on === 'boolean' && isHex(v.hex)) return { on: v.on, hex: v.hex.toLowerCase() };
  return 'default';
}
// A hunter, every field type-guarded onto the defaults: what a save or a slot wrote is never trusted as it stands
function hunterOf(h){
  const o = clone(DEFAULTS);
  if (!h || typeof h !== 'object') return o;
  if (h.g === 'f' || h.g === 'm') o.g = h.g;
  for (const k of SLOTS) if (Number.isInteger(h[k]) && h[k] >= 0) o[k] = h[k];
  for (const k of ['face', 'hair', 'brow', 'eyes', 'nose', 'mouth']) if (Number.isInteger(h[k]) && h[k] >= 0) o[k] = h[k];
  if (h.cloth === 0 || h.cloth === 1) o.cloth = h.cloth;
  if (h.lash === 0 || h.lash === 1 || h.lash === 2) o.lash = h.lash;
  if (h.col && typeof h.col === 'object') for (const k of COLOUR_PARTS) if (isHex(h.col[k])) o.col[k] = h.col[k].toLowerCase();
  if (Array.isArray(h.skinXY) && h.skinXY.length === 2 && h.skinXY.every(v => Number.isInteger(v) && v >= 0 && v <= 255))
    o.skinXY = h.skinXY.slice();
  if (h.pig && typeof h.pig === 'object') for (const s of SLOTS) o.pig[s] = pigRowOf(h.pig[s]);
  if (h.pose && typeof h.pose === 'object' && typeof h.pose.list === 'string' && typeof h.pose.clip === 'string')
    o.pose = { list: h.pose.list, clip: h.pose.clip };
  const w = h.weapon;
  if (w && typeof w === 'object'){
    if (typeof w.cls === 'string' && (w.cls === '' || wClass(w.cls)))
      o.weapon = { cls: w.cls, model: typeof w.model === 'string' ? w.model : '', drawn: w.drawn === true,
                   stance: typeof w.stance === 'string' ? w.stance : '',
                   attach: attachOf(w) };
  }
  return o;
}
// THE ATTACHMENT (one at a time): '' none, 'barrel' (flag 0x20: the Light Bowgun's Long Barrel, the Heavy's Power
// Barrel), 'silencer' (Light, 0x10), 'shield' (Heavy, 0x80). An earlier build of this port held checkboxes (`parts`, its
// barrel once called `scope`): the first one set, in that order, is kept.
function attachOf(w){
  if (['', 'barrel', 'silencer', 'shield'].includes(w.attach)) return w.attach;
  const p = w.parts && typeof w.parts === 'object' ? w.parts : {};
  return p.barrel === true || p.scope === true ? 'barrel' : p.silencer === true ? 'silencer' : p.shield === true ? 'shield' : '';
}
const state = clone(DEFAULTS);
let SAVED = null;
try { SAVED = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (_) {}
if (!SAVED || typeof SAVED !== 'object') SAVED = null;
const savedAny = (() => { try { return localStorage.getItem(LS_KEY) !== null; } catch (_) { return false; } })();
if (SAVED) Object.assign(state, hunterOf(SAVED));
let savedChain = SAVED && Array.isArray(SAVED.chain) ? { chain: SAVED.chain, chainLoop: !!SAVED.chainLoop } : null;

const recById = Object.fromEntries(SLOTS.map(s => [s, new Map(DATA.armor[s].map(r => [r.id, r]))]));
// the record worn in a slot (0: none)
const worn = slot => (state[slot] ? recById[slot].get(state[slot]) || null : null);

// The model a slot draws: the worn record's model for this gender. With nothing worn: the head draws no armour (the
// hairstyle shows); the chest, arms, waist and legs draw the innerwear the Hunter panel picks (armor.json inner: which
// one the game draws is not read).
function modelFor(slot){
  const r = worn(slot);
  if (r) return r[state.g] || null;
  if (slot === 'helm') return null;
  const inner = DATA.inner && DATA.inner[state.g] && DATA.inner[state.g][slot];
  return (inner && inner[state.cloth]) || null;
}
const pieceRec = slot => { const k = modelFor(slot); return k ? DATA.pieces[k] || null : null; };

// ---- the hunter's colours (base/ui/colour-rows.js; game.js colourParts) -----------------------------------------------------
// Skin Tone, Hair Color, Eye Color (Right) and (Left): the character creator's own rows and words. Each is applied the way
// the game's own pixel shader applies it (READ: ShaderPackage.sdf; armor.json _about.colors):
//   skin  PL_Skin_Mt / PL_EditFace_Mt (the face, and every piece that shows skin): tone x albedo / the albedo's own
//         reference tone (its first texel: colors.skin.ref). The game clamps the product at 1; the page does not.
//   hair  PL_Hair_Mt of the hairstyle: albedo x colour
//   eyes  PL_Eye_Mt: lerp(albedo, albedo x colour x 2, the iris mask) -- render/piece.js eyeMaterial
// A row's state is the base's: null (or 'default') = Default, or a '#rrggbb'. DEFAULT IS THE CHARACTER CREATOR'S FIRST
// PRESET for the hunter's gender (Raven, 2026-12-07: "Use first preset"; armor.json colors.first, defaultColourOf):
// its Skin Tone place on the map, its Hair Color, its two Eye Colors. The material's own values (the skin map's
// centre, no hair colour, an eye factor of 1) are what the game never shows. The colours are sRGB as
// picked and multiply in linear light (INFERRED: the game's conversion of the appearance's colour bytes is not read).
const SKIN_TYPES = new Set(['PL_Skin_Mt', 'PL_EditFace_Mt']);
const _col = new THREE.Color(), _ref = new THREE.Color();
const skinHexAt = (x, y) => { const i = 4 * (y * SKIN_MAP.w + x), d = SKIN_MAP.data;
  return '#' + [d[i], d[i + 1], d[i + 2]].map(v => v.toString(16).padStart(2, '0')).join(''); };
// the skin map at a UV as the sampler reads it: the four texels around it, mixed in linear light
function skinHexAtUV(u, v){
  const W = SKIN_MAP.w, H = SKIN_MAP.h;
  const fx = Math.min(Math.max(u * W - 0.5, 0), W - 1), fy = Math.min(Math.max(v * H - 0.5, 0), H - 1);
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(x0 + 1, W - 1), y1 = Math.min(y0 + 1, H - 1);
  const tx = fx - x0, ty = fy - y0, out = new THREE.Color(0, 0, 0);
  for (const [x, y, w] of [[x0, y0, (1 - tx) * (1 - ty)], [x1, y0, tx * (1 - ty)], [x0, y1, (1 - tx) * ty], [x1, y1, tx * ty]]){
    _col.set(skinHexAt(x, y)); out.r += _col.r * w; out.g += _col.g * w; out.b += _col.b * w;
  }
  return '#' + out.getHexString();
}
const SKIN_DEFAULT = SKIN_MAP ? skinHexAtUV(COLORS.skin.uv[0], COLORS.skin.uv[1]) : null;
const colourOf = part => { const v = colourRows.charColor[part]; return isHex(v) ? v.toLowerCase() : null; };
// a row's Default: the first preset's colour for the hunter's gender (the skin's: the map at the preset's place)
const firstPreset = () => (COLORS && COLORS.first && COLORS.first[state.g]) || null;
function defaultColourOf(part){
  const f = firstPreset();
  if (part === 'skin') return f && SKIN_MAP ? skinHexAt(f.skin[0], f.skin[1]) : SKIN_DEFAULT;
  return (f && isHex(f[part])) ? f[part] : null;
}
const colourNow = part => colourOf(part) || defaultColourOf(part);
// THE FACE'S MESH GROUPS. Every mesh a model flags as drawn is in its scene (scripts/build_viewer.py: MOD3 flag bit 0),
// so the face's options are chosen here, by mesh group: below 100 always; ONE of 100 / 101 / 102 = the creator's
// Eyelash Length, Short / Average / Long (INFERRED from the three meshes, each longer than the last); 200-253 = the
// facial hair (which creator type shows which group is not read: none is drawn).
const lashNow = () => state.lash != null ? state.lash : (firstPreset() && firstPreset().lash != null ? firstPreset().lash : 1);
function faceGroups(){
  const root = mounted.face;
  if (!root) return;
  const meshes = [];
  root.traverse(o => { if (o.isMesh || o.isSkinnedMesh) meshes.push(o); });
  const lashes = new Set(meshes.map(o => o.userData.part | 0).filter(g => g >= 100 && g < 200));
  // a face with the three lengths shows the chosen one; a face with one group in 100-199 has no choice to make
  const lash = lashes.size > 1 ? 100 + lashNow() : [...lashes][0];
  for (const o of meshes){
    const g = o.userData.part | 0;
    // 200 and up: only the meshes this page drew before 2026-12-07 (flag bit 1 as well as bit 0: m_face001's group
    // 300 and the special face m_face002's groups). What those groups are is not read; the facial hair has bit 0 alone
    o.visible = g < 100 || g === lash || (g >= 200 && !!((o.userData.flags | 0) & 2));
  }
}
function applyHunterColours(){
  if (!SKIN_MAP) return;
  const skin = new THREE.Color(colourNow('skin'));
  const hair = colourNow('hair'), eye = { r: colourNow('eyeR'), l: colourNow('eyeL') };
  for (const [k, root] of Object.entries(mounted)){
    for (const mat of (root.userData.mats || [])){
      const ud = mat.userData, type = (ud.mrl || {}).type;
      if (SKIN_TYPES.has(type)){
        const ref = COLORS.skin.ref[ud.albedo];
        if (!ref) continue;
        _ref.setRGB(ref[0] / 255, ref[1] / 255, ref[2] / 255, THREE.SRGBColorSpace);
        mat.color.setRGB(skin.r / Math.max(_ref.r, 1e-4), skin.g / Math.max(_ref.g, 1e-4), skin.b / Math.max(_ref.b, 1e-4));
      } else if (type === 'PL_Hair_Mt' && k === 'hair'){
        if (hair) mat.color.set(hair); else mat.color.setRGB(1, 1, 1);
      } else if (ud.eye){
        const c = eye[ud.eye.side];
        if (c) ud.eye.colour.value.set(c); else ud.eye.colour.value.setRGB(1, 1, 1);
      }
    }
  }
  paintSkinBoard();
}
const colourRows = createColourRows(GAME, {
  openPalette: (...a) => pigPanel.openCharacter(...a),
  get saveState(){ return saveState; },
  scene,
  defaultColour: part => defaultColourOf(part),
  // the armour's too: a piece may take the hunter's Hair Color (armor[].sc hairA / hairB)
  applyColours: () => { applyHunterColours(); if (armourReady) applyArmourColours(); },
});
colourRows.buildColorLists();
// the rows' state as the hunter holds it, and back onto the rows
function colourState(){
  state.col = Object.fromEntries(COLOUR_PARTS.map(k => [k, colourOf(k)]));
  if (!(state.skinXY && SKIN_MAP && skinHexAt(state.skinXY[0], state.skinXY[1]) === state.col.skin)) state.skinXY = null;
}
function paintColourRows(){
  for (const k of COLOUR_PARTS){ colourRows.charColor[k] = state.col[k]; colourRows.paintRow(k); }
}
// THE GAME'S SKIN TONE MAP, under the Skin Tone row: the creator picks the tone as a place on this map (two bytes of the
// appearance; INFERRED: byte / 255 = the material's fAddColorUV, so byte x reads texel x). A click or a drag picks the
// tone there; the ring shows the place while the row's colour is the map's at it, and the first preset's on Default.
let paintSkinBoard = () => {};
if (SKIN_MAP && document.getElementById('skinColor')){
  const field = document.getElementById('skinColor').closest('.field');
  const wrap = document.createElement('div'); wrap.className = 'field pig-board';
  const cv = document.createElement('canvas'); cv.width = SKIN_MAP.w; cv.height = SKIN_MAP.h;
  cv.style.maxWidth = '200px'; cv.style.imageRendering = 'auto'; cv.style.touchAction = 'none';
  cv.title = "The game's skin tone map: click or drag to pick a tone";
  wrap.appendChild(cv);
  field.parentElement.insertBefore(wrap, field.nextSibling);
  const cx = cv.getContext('2d');
  paintSkinBoard = () => {
    cx.drawImage(SKIN_MAP.img, 0, 0);
    const v = colourOf('skin');
    let at = null;
    if (!v) at = firstPreset() ? firstPreset().skin : [COLORS.skin.uv[0] * SKIN_MAP.w - 0.5, COLORS.skin.uv[1] * SKIN_MAP.h - 0.5];
    else if (state.skinXY && skinHexAt(state.skinXY[0], state.skinXY[1]) === v) at = state.skinXY;
    if (!at) return;
    for (const [w, c] of [[4, 'rgba(0,0,0,.75)'], [2, '#fff']]){
      cx.beginPath(); cx.arc(at[0] + 0.5, at[1] + 0.5, 7, 0, Math.PI * 2); cx.lineWidth = w; cx.strokeStyle = c; cx.stroke();
    }
  };
  const pick = e => {
    const r = cv.getBoundingClientRect();
    const x = Math.max(0, Math.min(SKIN_MAP.w - 1, Math.floor((e.clientX - r.left) / r.width * SKIN_MAP.w)));
    const y = Math.max(0, Math.min(SKIN_MAP.h - 1, Math.floor((e.clientY - r.top) / r.height * SKIN_MAP.h)));
    state.skinXY = [x, y];
    colourRows.charColor.skin = skinHexAt(x, y);
    colourRows.paintRow('skin');
    colourRows.applyCharColors(performance.now() / 1000);
  };
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); pick(e); });
  cv.addEventListener('pointermove', e => { if (e.buttons & 1) pick(e); });
  cv.addEventListener('pointerup', () => saveState());
}

// ---- pigment (base/ui/pigment.js) -------------------------------------------------------------------------------------------
// A row colours the worn piece's dye-able region (docs/adapter.js dyeable / defaultPigHex; applyArmourColours below).
const rowPig = {};
const slotPigment = {};
let colourQueued = false;
function queueColours(){
  if (colourQueued) return;
  colourQueued = true;
  queueMicrotask(() => { colourQueued = false; applyAllColours(); });
}
for (const sl of SLOTS) Object.defineProperty(slotPigment, sl, {
  enumerable: true, get: () => rowPig[sl] || null, set: v => { rowPig[sl] = v || null; queueColours(); } });
function pigmentOf(){ return null; }
const rgb255 = h => isHex(h) ? hexRGB(h) : null;
const pigPanel = createPigment(GAME, {
  SLOTS, slotPigment, rgb255,
  get saveState(){ return saveState; },
  DEVIANTS: [],
  deviant: { on: false, a: '#000000', b: '#000000', anim: 'fade' },
  deviantMix: () => 0,
  defaultPigHex: slot => adapter.defaultPigHex(slot),
  dyeable: slot => adapter.dyeable(slot),
  dyeableNoneReason: 'Nothing is worn: the innerwear shows',
  pigmentColours: () => adapter.pigmentColours(),
  pigmentSections: () => adapter.pigmentSections(),
});
const { followDefaultPig, paintDyeable, pigOnDef, readSlotPigments, applyPigDef } = pigPanel;
var armourReady = true;   // hoisted: the hunter's colour rows are built first and must not reach the rows before this
const PIG_NONE = pigPanel.PIG_NONE;
// the rows, as the hunter's state holds them
function pigStateOfRows(){
  const o = {};
  for (const sl of SLOTS) o[sl] = pigOnDef.has(sl) ? 'default'
    : { on: document.getElementById('pgOn_' + sl).checked, hex: document.getElementById('pg_' + sl).value.toLowerCase() };
  return o;
}
// the hunter's rows onto the panel: Default rows take the worn piece's own colour (and follow the armour from here)
function applyPigRows(pig, pigDev){
  applyPigDef(SLOTS.filter(sl => pig[sl] === 'default'));
  for (const sl of SLOTS){
    const v = pig[sl], cb = document.getElementById('pgOn_' + sl), col = document.getElementById('pg_' + sl);
    if (v === 'default'){ const h = adapter.defaultPigHex(sl); cb.checked = !!h; col.value = h || PIG_NONE; }
    else { cb.checked = v.on; col.value = v.hex; }
  }
  document.getElementById('pgOn_all').checked = false; document.getElementById('pg_all').value = PIG_NONE;
  pigPanel.applySlotDev(pigDev || [null, null, null, null, null]);
  readSlotPigments(); paintDyeable();
}
// THE DYE MASK (the Pigment panel's tick; Raven, 2026-12-07: "only show the dyable regions as magenta, gray out the
// other regions"): everything grey, and magenta where a worn piece's pigment lands (render/piece.js dyeShow / uDyeOn)
const maskCb = document.getElementById('maskdbg');
maskCb.checked = false;
if (maskCb.closest('label')) maskCb.closest('label').title = 'Magenta: where each worn piece\'s pigment lands. Everything else is greyed out';
maskCb.addEventListener('change', () => { dyeShow.value = maskCb.checked ? 1 : 0; });
// THE ARMOUR'S COLOURS onto each worn piece (render/piece.js dyeMaterial; armor.json _about.dye). Region A and region B
// each take the game's own colour for the worn record where it has one (armor[].sc; hairA / hairB: the hunter's Hair
// Color instead), at the record's intensity; the slot's pigment row, off Default, replaces the colour of the region the
// record's pigment drives (armor[].dye), at that region's own intensity or 1. The numbers go in SQUARED, as the game's
// shader squares its own. The innerwear (nothing worn) keeps intensity 0: as painted.
function applyArmourColours(){
  const hair = hexRGB(colourNow('hair') || '#000000').map(v => v / 255);
  for (const sl of SLOTS){
    const root = mounted[sl], rec = worn(sl);
    if (!root || !root.userData.mats) continue;
    const sc = (rec && rec.sc) || {};
    const pick = rec && !pigOnDef.has(sl) ? rowPig[sl] : null;
    const region = k => {
      const d = sc[k];
      let rgb = d ? (sc[k === 'a' ? 'hairA' : 'hairB'] ? hair : d) : null, a = d ? d[3] : 0;
      if (pick && (rec.dye === 'b' ? 'b' : 'a') === k){ rgb = pick.map(v => v / 255); a = d ? d[3] : 1; }
      return rgb ? [rgb[0] * rgb[0], rgb[1] * rgb[1], rgb[2] * rgb[2], a] : [1, 1, 1, 0];
    };
    const A = region('a'), B = region('b');
    // the dye mask view's magenta: the region this slot's pigment row drives, where the row is live (adapter.dyeable)
    const on = rec && adapter.dyeable(sl).can ? (rec.dye === 'b' ? [0, 1] : [1, 0]) : [0, 0];
    for (const m of root.userData.mats){
      const u = m.userData.dye;
      if (u){ u.uDyeA.value.set(A[0], A[1], A[2], A[3]); u.uDyeB.value.set(B[0], B[1], B[2], B[3]); u.uDyeOn.value.set(on[0], on[1]); }
    }
  }
}
// the hunter's colours and the armour's onto whatever is mounted (the rows' applyColours runs both)
function applyAllColours(){ colourRows.applyCharColors(performance.now() / 1000); }

// ---- mounting -----------------------------------------------------------------------------------------------------------
// Each slot loads on its own ticket: a fast scroll through a list fires faster than models load, and a load that comes
// back stale drops its result instead of mounting it.
const shown = {};                         // the piece record each slot is showing
const ticket = {};
function unmount(k){
  if (mounted[k]){ world.remove(mounted[k]); releasePiece(mounted[k]); delete mounted[k]; delete shown[k]; }
}
async function mountOne(k, rec){
  const t = ticket[k] = (ticket[k] || 0) + 1;
  if (shown[k] === rec && mounted[k]) return;
  if (!rec){ unmount(k); return; }
  const root = await loadPiece(rec, { wire: camBar.wireOn });
  if (t !== ticket[k]){ releasePiece(root); return; }
  unmount(k);
  root.userData.slot = k;
  world.add(root); mounted[k] = root; shown[k] = rec;
}

// ONE SKELETON FOR EVERY MODEL. The armour pieces share one bind frame (the hips at the origin); the faces, eye lenses
// and hairstyles are authored in another, with bone 3 at the origin (READ from the files: every face's and hairstyle's
// bones 2-4 sit 0.381 m lower and 0.055 m further forward than the armour's). The game joins models by bone id, so each
// model here is placed so that its first bone (parent-first) that the body also has lands on the body's: a rigid move of
// the model's root, identity for the armour itself. The body is the first mounted of chest, legs, arms, waist, head.
const _am = new THREE.Matrix4(), _ap = new THREE.Matrix4(), _ai = new THREE.Matrix4();
function alignMounts(){
  const ref = ['body', 'leg', 'arm', 'wst', 'helm'].map(k => mounted[k]).find(Boolean);
  if (!ref) return;
  ref.position.set(0, 0, 0); ref.quaternion.identity(); ref.scale.set(1, 1, 1);
  ref.updateMatrixWorld(true);
  const refBones = new Map(gidBonesOf(ref).map(b => [b.gid, b.node]));
  for (const root of Object.values(mounted)){
    if (root === ref) continue;
    root.position.set(0, 0, 0); root.quaternion.identity(); root.scale.set(1, 1, 1);
    root.updateMatrixWorld(true);
    const b = gidBonesOf(root).find(x => refBones.has(x.gid));
    if (!b) continue;
    // world move M = body bone x inverse(piece bone), as the root's local transform under its parent
    _am.copy(refBones.get(b.gid).matrixWorld).multiply(_ai.copy(b.node.matrixWorld).invert());
    _ap.copy(root.parent.matrixWorld);
    _am.premultiply(_ai.copy(_ap).invert()).multiply(_ap);
    _am.decompose(root.position, root.quaternion, root.scale);
    root.updateMatrixWorld(true);
  }
}

// THE FACE'S SHAPE: each creator type is a set of local positions for its part's face bones (FACE_EDIT; type 1 is the
// model as it is). Written straight onto the bones of the face and of its eye lenses (which carry four of the eye
// bones), and into each model's stored rest pose, so Bind Pose and a motion ending keep the face. No motion drives
// these bones: the hunter's lists move the body's, and the pose driver leaves every other bone where it is.
function applyFaceShape(){
  const fe = FACE_EDIT && FACE_EDIT[state.g];
  if (!fe) return;
  for (const k of ['face', 'eyes']){
    const root = mounted[k];
    if (!root) continue;
    const nodes = new Map();
    for (const b of gidBonesOf(root)) if (!nodes.has(b.gid)) nodes.set(b.gid, b.node);
    const moved = new Set();
    for (const part of fe.parts){
      const t = part.types[state[FACE_PARTS[part.key][0]]] || part.types[0];
      part.bones.forEach((gid, i) => {
        const n = nodes.get(gid);
        if (n){ n.position.set(t[3 * i], t[3 * i + 1], t[3 * i + 2]); moved.add(n); }
      });
    }
    for (const e of root.userData.bind) if (moved.has(e[0])) e[1].copy(e[0].position);
  }
}

// WHAT THE WORN HELM DOES TO THE FACE AND THE HAIR (armor.json helms; scripts/build_viewer.py build_helms). Every helm
// carries the game's own rule, its <helm>.evhl (cEquipVisualHelmParam; the property names are READ from the exe):
//   hair   mDrawHair: the hairstyle is drawn under this helm, or it is not (refresh).
//   fit    mHairJointData: for each hairstyle, where this helm puts the hair's control bones (ids 110 ...) and how it
//          scales them -- the game tucks the hair under the helm and shrinks the strands it wants gone to 0.1 or 0.01.
//          A hairstyle the helm has no record for is drawn as it is (what the game does then is not read).
//   face   mFaceJointScale: the game has no switch that hides the face; it shrinks it inside a helm that covers it
//          (0.7, 0.8, 0.6 on many closed helms, 0.05 on the full masks). Put on the HEAD joint (bone 4) of the face
//          and of its eye lenses (INFERRED: the property names no joint; the same file's hair joints are local to it).
// A scale goes on the bone's node, so the bone's own strands and the chain below it shrink together (INFERRED: where
// the motion converter writes scale tracks; the game's joint scale rule is not read). Everything is written into the
// model's stored rest pose as well, so Bind Pose and a motion ending keep it, and taken back out when the helm changes.
// A motion drives the head joint every frame, so the face scale is put back after each pose step (fitFacePosed).
const HEAD_JOINT = 4;
const helmVisual = () => { const r = worn('helm'), k = r && r[state.g]; return (k && DATA.helms && DATA.helms[k]) || null; };
const helmFits = new Map();               // fit file -> the promise of its data
function helmFit(hv){
  if (!hv || !hv.hair || !hv.fit) return Promise.resolve(null);
  if (!helmFits.has(hv.fit)) helmFits.set(hv.fit, loadJson(hv.fit).catch(() => null));
  return helmFits.get(hv.fit);
}
let faceScale = null;                     // the worn helm's face scale (a Vector3), null: none
function fitHelm(hv, fit){
  // the hairstyle: back to its own shape, then this helm's record for it
  const hair = mounted.hair;
  if (hair){
    for (const [e, p, s] of hair.userData.helmFit || []){
      e[1].copy(p); e[3].copy(s); e[0].position.copy(p); e[0].scale.copy(s);
    }
    const undo = hair.userData.helmFit = [];
    const id = /hair(\d+)\.glb$/.exec((shown.hair && shown.hair.glb) || '');
    const row = fit && id && fit[+id[1]];   // [bone id, x, y, z, sx, sy, sz, ...]
    if (row){
      const nodes = new Map();
      for (const b of gidBonesOf(hair)) if (!nodes.has(b.gid)) nodes.set(b.gid, b.node);
      for (let i = 0; i + 6 < row.length; i += 7){
        const n = nodes.get(row[i]), e = n && hair.userData.bind.find(x => x[0] === n);
        if (!e) continue;
        undo.push([e, e[1].clone(), e[3].clone()]);
        e[1].set(row[i + 1], row[i + 2], row[i + 3]); e[3].set(row[i + 4], row[i + 5], row[i + 6]);
        n.position.copy(e[1]); n.scale.copy(e[3]);
      }
    }
  }
  // the face and its eye lenses: the head joint's rest scale
  faceScale = hv && hv.face ? new THREE.Vector3(hv.face[0], hv.face[1], hv.face[2]) : null;
  for (const k of ['face', 'eyes']){
    const root = mounted[k], b = root && gidBonesOf(root).find(x => x.gid === HEAD_JOINT);
    const e = b && root.userData.bind.find(x => x[0] === b.node);
    if (!e) continue;
    if (!root.userData.headScale) root.userData.headScale = e[3].clone();
    e[3].copy(root.userData.headScale);
    if (faceScale) e[3].multiply(faceScale);
    if (!pose.mixer) b.node.scale.copy(e[3]);
  }
}
function fitFacePosed(){
  if (!faceScale) return;
  for (const k of ['face', 'eyes']){
    const root = mounted[k], b = root && gidBonesOf(root).find(x => x.gid === HEAD_JOINT);
    if (b) b.node.scale.multiply(faceScale);
  }
}

let loads = 0;
function setLoading(on){
  loads = Math.max(0, loads + (on ? 1 : -1));
  document.getElementById('loading').hidden = loads === 0;
}
async function refresh(){
  setLoading(true);
  try {
    const chars = DATA.chars[state.g];
    const jobs = SLOTS.map(slot => mountOne(slot, pieceRec(slot)));
    // the face model is the hunter's one editable face (adapter.js faceModel); state.face is its creator Face type
    const fm = adapter.faceModel();
    jobs.push(mountOne('face', DATA.pieces[chars.face[fm]] || null));
    jobs.push(mountOne('eyes', DATA.pieces[chars.eyes[fm]] || null));
    // THE HAIRSTYLE UNDER A HELM: drawn where the game draws it under this helm (its rule's mDrawHair; helmVisual,
    // above), taken away where it does not; a helm with no rule hides it (the MHFU app's rule). A complete character
    // head (armor.json chars.heads) hides it too: its hair is its own (INFERRED, the game's rule is not read)
    const hv = helmVisual();
    const bare = (worn('helm') && !(hv && hv.hair)) || (chars.heads && chars.heads[fm]);
    jobs.push(mountOne('hair', bare ? null : DATA.pieces[chars.hair[state.hair]] || null));
    jobs.push(refreshWeapon());
    const fit = helmFit(hv);
    await Promise.all(jobs);
    const fitData = await fit;
    if (helmVisual() === hv) fitHelm(hv, fitData);   // a helm picked meanwhile fits on its own refresh
    alignMounts();
    applyFaceShape();
    faceGroups();
    applyAllColours();
    if (camBar.wireOn) camBar.paintWire();
  } catch (e) { noteError(e && e.message || e); }
  finally { setLoading(false); }
  saveState();
}

// ---- the Armor Pieces panel (base/ui/armor-panel.js) --------------------------------------------------------------------
const filterEl = document.getElementById('filter');
const slotSel = Object.fromEntries(SLOTS.map(s => [s, document.querySelector('select[data-slot="' + s + '"]')]));
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
function selectToken(sel, slot, v){
  sel.value = v;
  if (sel.value !== v && v){
    sel.insertAdjacentHTML('afterbegin', '<option value="' + esc(v) + '">' + esc(armorPanel.labelOf(slot, v)) + '</option>');
    sel.value = v;
  }
}
// what follows a new piece in a slot: its Default pigment, the rows it allows
function onPieceChange(slot){
  if (pigOnDef.has(slot)) followDefaultPig(slot);
  paintDyeable();
  applyAllColours();
  saveState();
}
const armorPanel = createArmorPanel(GAME, {
  get SAVED(){ return { hunterType: state.type }; },
  SLOTS,
  get gender(){ return state.g; },
  get saveState(){ return saveState; },
  selectToken,
  setSlot: async (slot, v) => { state[slot] = v === 'none' ? 0 : (+v || 0); await refresh(); },
  onPieceChange,
  armorOptions: (slot, type) => adapter.armorOptions(slot, type),
  armorSpecials: slot => adapter.armorSpecials(slot),
  legacyModel: (slot, v, any) => adapter.legacyModel(slot, v, any),
});
// NO TYPE FILTER: MHW has no Blademaster / Gunner pieces (docs/adapter.js armorOptions), so the row is hidden, and so is
// Settings -> "Treat Head Armors as Blademaster/Gunner"
document.getElementById('htype').closest('.field').hidden = true;
// the five selects from the hunter's records, then the panel's lists around them
function paintArmorSelects(){
  document.getElementById('htype').value = state.type;
  armorPanel.hunterType = state.type;
  for (const slot of SLOTS){
    const tok = adapter.tokenOfRecord(slot, state[slot]);
    if (tok === 'none') state[slot] = 0;                 // a record this gender cannot wear
    slotSel[slot].innerHTML = '<option value="' + tok + '"></option>';
    slotSel[slot].value = tok;
  }
  armorPanel.rebuildSelects(filterEl.value);
}

// ---- the Hunter panel (base/ui/hunter-panel.js) -------------------------------------------------------------------------
const poseSel = document.getElementById('pose');
const hunterPanel = createHunterPanel(GAME, {
  openPalette: (...a) => pigPanel.openCharacter(...a),
  charStyles: part => adapter.charStyles(part),
  paintCount: () => adapter.paintCount(),
  clothingOptions: () => adapter.clothingOptions(),
  get clothingDefault(){ return String(state.cloth); },
  poseOptions: () => adapter.poseOptions(),
  facePaint: null,
  get gender(){ return state.g; },
  get saveState(){ return saveState; },
  setGender: g => setGender(g),
  refreshChar: async () => {
    state.face = +document.getElementById('faceStyle').value || 0;
    state.hair = +document.getElementById('hairStyle').value || 0;
    await refresh();
  },
  applyFacePaint(){}, setBody(){},
  setClothing: async () => { state.cloth = +document.getElementById('clothing').value || 0; await refresh(); },
  onPoseChange: v => onPoseChange(v),
});
document.getElementById('lashLen').addEventListener('change', e => { state.lash = +e.target.value || 0; faceGroups(); saveState(); });
// Brow Type, Eyes, Nose, Mouth: the panel wires Face and Hairstyle itself (refreshChar); these four only move bones
for (const [key, [field, id]] of Object.entries(FACE_PARTS)){
  if (key === 'face') continue;
  document.getElementById(id).addEventListener('change', e => {
    state[field] = +e.target.value || 0;
    applyFaceShape(); saveState();
  });
}
// the Hunter panel's selects from the hunter's state
function paintHunterRows(){
  document.getElementById('genderSel').value = state.g;
  hunterPanel.buildStyleLists();
  const chars = DATA.chars[state.g];
  // the creator's shape lists (adapter.js faceTypes; Face itself is built by the panel through charStyles): a part the
  // data has not got hides its row
  for (const [key, [field, id]] of Object.entries(FACE_PARTS)){
    const sel = document.getElementById(id), list = adapter.faceTypes(key);
    state[field] = Math.max(0, Math.min(state[field], list.length - 1));
    sel.closest('.field').hidden = list.length < 2;
    if (key !== 'face') sel.innerHTML = list.map((e, i) => '<option value="' + i + '">' + e.label + '</option>').join('');
    sel.value = String(state[field]);
  }
  state.hair = Math.min(state.hair, chars.hair.length - 1);
  document.getElementById('faceStyle').value = String(state.face);
  document.getElementById('hairStyle').value = String(state.hair);
  document.getElementById('clothing').value = String(state.cloth);
  document.getElementById('lashLen').value = String(lashNow());
  paintColourRows();
  rebuildPoseList();
}
// THE HUNTER'S POSE (the Hunter panel's Pose select, GU's): every list's whole-body motions (adapter.js poseOptions);
// "Bind Pose" stops the clip
function poseIndex(){
  const i = adapter.poseOptions().findIndex(p => p.list === state.pose.list && p.clip === state.pose.clip);
  return i >= 0 ? 'g:' + i : '';
}
function rebuildPoseList(){
  poseSel.innerHTML = '<option value="">Bind Pose</option>';
  hunterPanel.buildPoseList();
  poseSel.value = poseIndex();
  if (!poseSel.value) state.pose.clip = '';
}
function poseFromSelect(){
  const v = poseSel.value;
  const p = /^g:\d+$/.test(v) ? adapter.poseOptions()[+v.slice(2)] : null;
  if (p){ state.pose.list = p.list; state.pose.clip = p.clip; } else state.pose.clip = '';
}
async function onPoseChange(){
  if (!animPanel.chainDriving) animPanel.chainStop();
  sheatheForPose();
  poseFromSelect();
  await playPose(); saveState();
}
async function setGender(g){
  if (g !== 'f' && g !== 'm') return;
  state.g = g;
  // a record the other body cannot wear comes off (paintArmorSelects); the face and hair keep their index
  paintArmorSelects(); paintHunterRows(); buildStanceList();
  await refresh();
  for (const sl of SLOTS) if (pigOnDef.has(sl)) followDefaultPig(sl);
  paintDyeable();
  await playPose();
}

// ---- pose playing -----------------------------------------------------------------------------------------------------
// the gender's motion packs
function poseSet(){
  const lists = DATA.poses && DATA.poses[state.g];
  return lists ? { lists } : null;
}
function restoreAllBind(){ for (const root of Object.values(mounted)) restoreBind(root); }
// WHAT PLAYS (the MHGU viewer's applyWeaponState): a drawn weapon plays its Stance -- a clip of the class's own pack --
// and a sheathed one, or none, the hunter's Pose; the Pose keeps its choice while a stance plays, so sheathing returns to
// it, and picking a pose sheathes the weapon.
function nowPlaying(){
  const w = state.weapon, c = wClass(w.cls);
  if (c && w.model && w.drawn && w.stance) return { list: c.key, clip: w.stance, stance: true };
  return { list: state.pose.list, clip: state.pose.clip, stance: false };
}
// THE LOOP: the game's own flag on each clip (armor.json poses clips[].loop) where the Loop button has not been pressed:
// a stance the game loops repeats, the others play once and hold; the Common pack's clips repeat (the base's rule for a
// hunter pose). The Animation panel's Loop overrides it (pose.clipLoop, below).
function clipMeta(list, clip){
  const P = poseSet(), l = P && P.lists.find(x => x.id === list);
  return (l && l.clips.find(c => c.clip === clip)) || null;
}
let poseTicket = 0;
async function playPose(){
  const t = ++poseTicket;
  const P = poseSet(), now = nowPlaying();
  const l = P && P.lists.find(x => x.id === now.list);
  if (!P || !l || !now.clip || !l.clips.some(c => c.clip === now.clip)){ pose.stop(); restoreAllBind(); return; }
  const meta = clipMeta(now.list, now.clip);
  await pose.play(Object.assign({ file: l.file, rig: l.rig, clip: now.clip, loop: !!(meta && meta.loop) },
                                now.stance ? { stance: true } : {}));
  if (t !== poseTicket) return;
}
function sheatheForPose(){
  if (!state.weapon.cls || !state.weapon.drawn) return;
  state.weapon.drawn = false; weaponDrawnSel.value = '0'; buildStanceList();
}

// ---- weapon -------------------------------------------------------------------------------------------------------------
// THE WEAPON: one model per weapon (weapons.json models, weNNN), its parts each under their own root bone (the sword and
// its shield, the bow and its quiver). Where the game puts it is the class's stances file (below), from running the
// game's own weapon code over its tables; the weapon is no figure of the pose driver (its bones are its own, not the rig's).
const weaponClassSel = document.getElementById('weaponClass'), weaponModelSel = document.getElementById('weaponModel'),
      weaponDrawnSel = document.getElementById('weaponDrawn'), weaponPoseSel = document.getElementById('weaponPose');
const fieldOf = el => el.closest('.field');
// ONE ENTRY PER MODEL (the 4U viewer's rule): an upgrade line often keeps one model (Carbalite Sword, Carbalite Sword+),
// so the list is the class's models in table order, each named by every weapon that draws it
function weaponOptions(name){
  const groups = new Map();
  for (const w of WEAPONS.weapons[name] || []){
    if (!groups.has(w.model)) groups.set(w.model, { model: w.model, names: [] });
    const g = groups.get(w.model);
    if (!g.names.includes(w.name)) g.names.push(w.name);
  }
  return [...groups.values()];
}
function buildWeaponLists(){
  const w = state.weapon, c = wClass(w.cls);
  weaponClassSel.innerHTML = '<option value="">— none —</option>' +
    W_CLASSES.map(x => '<option value="' + esc(x.name) + '">' + esc(x.name) + '</option>').join('');
  weaponClassSel.value = w.cls;
  const opts = c ? weaponOptions(c.name) : [];
  if (c && !opts.some(o => o.model === w.model) && opts.length) w.model = opts[0].model;
  weaponModelSel.innerHTML = opts.map(o => '<option value="' + esc(o.model) + '" title="' + esc(o.names.join(' / ')) + '">' +
                                           esc(o.names.join(' / ')) + '</option>').join('');
  weaponModelSel.value = w.model;
  weaponDrawnSel.value = w.drawn ? '1' : '0';
  fieldOf(weaponModelSel).hidden = !c;
  fieldOf(weaponDrawnSel).hidden = !c;
  weaponPanel.paintRows(c ? c.key : '');
  if (typeof state.weapon.attach !== 'string') state.weapon.attach = '';
  paintAttachment();
  buildStanceList();
}
const weapon = { key: '', obj: null };
let weaponTicket = 0;
function unmountWeapon(){
  if (weapon.obj){ world.remove(weapon.obj); releasePiece(weapon.obj); }
  weapon.obj = null; weapon.key = '';
  dropExtras();
}
async function refreshWeapon(){
  const w = state.weapon, c = wClass(w.cls);
  const key = c && w.model ? w.model : '';
  wantStance();
  if (key === weapon.key && (key ? weapon.obj : true)) return;
  const t = ++weaponTicket;
  if (!key){ unmountWeapon(); return; }
  const rec = WEAPONS.models[key];
  if (!rec){ noteError('no weapon model ' + key); unmountWeapon(); return; }
  const obj = await loadPiece({ glb: rec.glb }, { wire: camBar.wireOn });
  if (t !== weaponTicket){ releasePiece(obj); return; }
  unmountWeapon();
  obj.visible = false;                    // until its pass places it (updateWeapon)
  world.add(obj); weapon.obj = obj; weapon.key = key;
}

// ---- stances --------------------------------------------------------------------------------------------------------------
// WHERE THE GAME PUTS THE WEAPON (stances/wNN.json, one per class; C:/MHFU-Extract/tools/build_stances.py, from running
// the game's weapon placement 0x09A933C0 and carry rule 0x09A92228 over its tables in an emulator). For each variant of
// the class (models the game's weapon pass treats alike) and each clip of the class pack, a timeline of states from clip
// frame f (60 a second); `rest` is the weapon away. A state is the frame's passes -- the game draws the Long Sword's blade
// in the hand and its scabbard on the back in two passes, so it gets a second copy of the model. Per pass:
//   m  each part root (the sword, the shield; the bow, the quiver) on hunter joint `joint`:
//      world = joint's world * T(pos) R(quat) S(scale); with `place` / `axes`, turned with `joint` but placed at joint
//      `place` plus pos along joint `axes` (the sheathed Sword & Shield)
//   b  bones the pass sets (the bow's fold, a gunlance's or bowgun's working parts): local quat and scale, and pos where
//      the pass moves it off the model's own offset (null: keep it)
//   s  the meshes drawn and their materials shown; the others the game hides by zeroing their alpha
const STANCES = new Map();
function loadStance(pack){
  if (!STANCES.has(pack))
    STANCES.set(pack, loadJson('stances/' + pack + '.json').catch(e => {
      STANCES.delete(pack); noteError('stances/' + pack + '.json: ' + (e && e.message || e)); return null; }));
  return STANCES.get(pack);
}
const stanceNow = { pack: null, data: null };
function wantStance(){
  const c = wClass(state.weapon.cls), pack = c ? c.key : null;
  if (stanceNow.pack === pack) return;
  stanceNow.pack = pack; stanceNow.data = null;
  if (pack) loadStance(pack).then(d => { if (stanceNow.pack === pack) stanceNow.data = d; });
}
// the second copy of the weapon for a frame with two passes (loaded once per model, hidden when not needed)
const extras = [];
let extrasFor = null, extrasLoading = false;
function dropExtras(){
  for (const o of extras){ world.remove(o); releasePiece(o); }
  extras.length = 0; extrasFor = null;
}
async function ensureExtras(n){
  if (!weapon.obj || extrasLoading) return;
  if (extrasFor !== weapon.key) dropExtras();
  if (extras.length >= n) return;
  extrasLoading = true;
  try {
    const key = weapon.key, rec = WEAPONS.models[key];
    while (extras.length < n){
      const o = await loadPiece({ glb: rec.glb }, { wire: camBar.wireOn });
      if (weapon.key !== key){ releasePiece(o); break; }
      extrasFor = key; extras.push(o); world.add(o);
    }
  } finally { extrasLoading = false; }
}
// a mounted piece carrying the rig the pose drives (every piece carries all of it)
function hunterRig(){
  for (const k of ['leg', 'body', 'wst', 'arm', 'face', 'hair', 'helm']) if (mounted[k]) return mounted[k];
  return null;
}
// the state for this frame: the drawn stance's timeline while its clip plays, else the variant's rest
function stanceState(){
  const D = stanceNow.data;
  if (!D || !weapon.obj) return null;
  const vi = D.variants.findIndex(v => v.models.includes(weapon.key));
  if (vi < 0) return null;
  const now = nowPlaying();
  if (now.stance && pose.action && now.list === D.pack && D.clips[now.clip]){
    const tl = D.clips[now.clip][vi], f = Math.floor(pose.action.time * D.fps + 1e-4);
    let si = tl[0][1];
    for (const [f0, k] of tl){ if (f0 > f) break; si = k; }
    return D.states[si];
  }
  return D.states[D.rest[vi]];
}
const _wm = new THREE.Matrix4(), _wi = new THREE.Matrix4(), _wv = new THREE.Vector3(), _wq = new THREE.Quaternion(),
      _ws = new THREE.Vector3();
const nodeOf = (root, j) => root.getObjectByName(String(j) + String(j));     // three.js names "12:12" "1212"
function applyPass(obj, pass, rig){
  restoreBind(obj);
  obj.updateMatrixWorld(true);
  for (const [r, [joint, pos, q, sc, place, axes]] of Object.entries(pass.m)){
    const node = nodeOf(obj, r), bone = nodeOf(rig, joint);
    if (!node || !bone) continue;
    if (place === undefined){
      _wm.compose(_wv.fromArray(pos), _wq.fromArray(q), _ws.fromArray(sc));
      _wm.premultiply(bone.matrixWorld);
    } else {
      const P = nodeOf(rig, place), A = nodeOf(rig, axes);
      if (!P || !A) continue;
      _wm.compose(_wv.set(0, 0, 0), _wq.fromArray(q), _ws.fromArray(sc));
      _wm.premultiply(_wi.extractRotation(bone.matrixWorld));
      _wv.fromArray(pos).applyMatrix4(_wi.extractRotation(A.matrixWorld)).add(_ws.setFromMatrixPosition(P.matrixWorld));
      _wm.setPosition(_wv);
    }
    _wm.premultiply(_wi.copy(node.parent.matrixWorld).invert());
    _wm.decompose(node.position, node.quaternion, node.scale);
  }
  for (const [g, [pos, q, sc]] of Object.entries(pass.b)){
    const node = nodeOf(obj, g);
    if (!node) continue;
    if (pos) node.position.fromArray(pos);
    node.quaternion.fromArray(q); node.scale.fromArray(sc);
  }
  const extra = bowgunParts();
  obj.traverse(o => {
    if (!o.isMesh || !o.userData.fuKey) return;
    const [mi, mat] = o.userData.fuKey.split('/'), shown = pass.s[mi];
    o.visible = (!!shown && shown.includes(+mat)) || (mi === '0' && extra.includes(+mat));
  });
}
// THE BOWGUN PARTS the weapon draw shows (0x088D5918; game.js weaponRows): mesh 0's material entry 1 with the barrel (flag
// 0x20: the Light Bowgun's Long Barrel, the Heavy's Power Barrel), entry 2 with the Silencer (Light, 0x10) or the Shield
// (Heavy, 0x80). The stances' material lists come from a gun with no part fitted. Every bowgun model's mesh 0 lists
// materials 0, 1, 2 in order, so an entry is its material number.
const LBG = 'Light Bowgun', HBG = 'Heavy Bowgun';
function bowgunParts(){
  const w = state.weapon;
  if (w.cls !== LBG && w.cls !== HBG) return [];
  if (w.attach === 'barrel') return [1];
  if ((w.cls === LBG && w.attach === 'silencer') || (w.cls === HBG && w.attach === 'shield')) return [2];
  return [];
}
// THE ATTACHMENT ROW: the panel's own Attachment / Form row (base/ui/hunter-tab.js weaponForm), as GU's bowguns use it --
// None, then the class's two parts in the game's words (f0019 section 1: 420 Long Barrel, 421 Silencer; 435 Power
// Barrel, 436 Shield). The Animation panel wires its change to weapon.setForm (below).
const weaponFormSel = document.getElementById('weaponForm');
const ATTACH = { [LBG]: [['', 'None'], ['barrel', 'Long Barrel'], ['silencer', 'Silencer']],
                 [HBG]: [['', 'None'], ['barrel', 'Power Barrel'], ['shield', 'Shield']] };
function paintAttachment(){
  const opts = ATTACH[state.weapon.cls], field = document.getElementById('weaponFormField');
  field.style.display = opts ? '' : 'none';
  if (!opts) return;
  field.querySelector('label').textContent = 'Attachment';
  weaponFormSel.innerHTML = opts.map(([v, l], i) => '<option value="' + (i ? i : '') + '">' + esc(l) + '</option>').join('');
  if (!opts.some(o => o[0] === state.weapon.attach)) state.weapon.attach = '';
  const i = opts.findIndex(o => o[0] === state.weapon.attach);
  weaponFormSel.value = i > 0 ? String(i) : '';
}
function setAttachment(v){
  const opts = ATTACH[state.weapon.cls];
  state.weapon.attach = opts && v && opts[v] ? opts[v][0] : '';
}
// every frame, after the hunter's pose: the weapon where the game has it
function updateWeapon(){
  if (!weapon.obj){ for (const o of extras) o.visible = false; return; }
  const st = stanceState(), rig = hunterRig();
  if (!st || !rig){ weapon.obj.visible = false; for (const o of extras) o.visible = false; return; }
  weapon.obj.visible = true;
  rig.updateMatrixWorld(true);
  st.forEach((pass, i) => {
    const o = i ? extras[i - 1] : weapon.obj;
    if (o){ o.visible = true; applyPass(o, pass, rig); }
  });
  if (st.length > 1 + extras.length) ensureExtras(st.length - 1);
  for (let i = st.length - 1; i < extras.length; i++) if (i >= 0) extras[i].visible = false;
}

// THE STANCE (the Weapon panel's, GU's): the class's own clips, enabled while drawn; drawing with none picked takes the
// first, as GU's does. The select's values are the clips' indices (the shared Animation panel's chain picks by index); the
// hunter keeps the clip's name. The game names none of its clips: they are set:slot, as it stores them.
function stanceClips(){
  const c = wClass(state.weapon.cls), P = poseSet();
  const l = c && P && P.lists.find(x => x.id === c.key);
  return (l && l.clips) || [];
}
function buildStanceList(){
  const w = state.weapon, clips = stanceClips();
  if (w.stance && !clips.some(x => x.clip === w.stance)) w.stance = '';
  if (w.drawn && !w.stance && clips.length) w.stance = clips[0].clip;
  weaponPoseSel.innerHTML = clips.map((x, i) => '<option value="' + i + '" title="' + esc(x.clip + ', ' + x.dur.toFixed(2) + ' s') + '">' +
                                                esc('Motion ' + x.clip) + '</option>').join('');
  const i = clips.findIndex(x => x.clip === w.stance);
  weaponPoseSel.value = i >= 0 ? String(i) : (clips.length ? '0' : '');
  weaponPoseSel.disabled = !w.drawn || !clips.length;
  fieldOf(weaponPoseSel).hidden = !wClass(w.cls);
}
weaponClassSel.onchange = async () => {
  if (!animPanel.chainDriving) animPanel.chainStop();
  state.weapon.cls = weaponClassSel.value; state.weapon.stance = '';      // a new class starts on its first stance
  const opts = weaponOptions(state.weapon.cls);
  state.weapon.model = opts.length ? opts[0].model : '';
  buildWeaponLists(); await refreshWeapon(); await playPose(); saveState();
  animPanel.paintChain();                                // another class's stances go muted, this one's play
};
weaponModelSel.onchange = () => {
  state.weapon.model = weaponModelSel.value;
  buildWeaponLists(); refreshWeapon().then(saveState);
};
weaponDrawnSel.onchange = async () => { animPanel.chainStop(); await applyWeaponState(); saveState(); };
weaponPoseSel.onchange = async () => { animPanel.chainStop(); await applyWeaponState(); saveState(); };
// what the Weapon panel's Carry and Stance and the Pose select say, on screen: the Animation panel's chain and previews
// set those controls and call this (base/ui/animation-panel.js applyWeaponState)
async function applyWeaponState(){
  state.weapon.drawn = weaponDrawnSel.value === '1' && !!wClass(state.weapon.cls);
  const clips = stanceClips();
  if (weaponPoseSel.value !== '' && clips[+weaponPoseSel.value]) state.weapon.stance = clips[+weaponPoseSel.value].clip;
  poseFromSelect();
  buildStanceList();
  await playPose();
}

// ---- the Animation panel (base/ui/animation-panel.js) ----------------------------------------------------------------------
// A stance is named to the panel by its clip (a class has one pack, wNN, so a clip names it).
const stancesOfClass = () => stanceClips().map(x => ({ clip: x.clip, label: 'Motion ' + x.clip }));
const dummySel = () => ({});
const animPanel = createAnimationPanel(GAME, {
  pose,
  weapon: {
    poses: stancesOfClass,
    classJson: () => { const c = wClass(state.weapon.cls); return c ? { name: c.name } : null; },
    // GU's weapon gimmicks: MHFU has none read (no Arrow or Kinsect)
    // the panel's Attachment / Form select is MHFU's bowgun Attachment (above): its change lands here
    setForm: v => setAttachment(v), step(){}, setArrow(){}, setKinsect: async () => {}, setKinsectElement(){},
    setKinsectMotion: async () => {},
  },
  weaponClassSel, weaponPoseSel, weaponDrawnSel,
  weaponFormSel,
  arrowSel: dummySel(), kinsectSel: dummySel(), kinsectElSel: dummySel(), kinsectMotSel: dummySel(),
  applyWeaponState,
  buildPoseList: () => rebuildPoseList(),
  get saveState(){ return saveState; },
  get SAVED(){ return savedChain; },
});
// the game's loop flag per clip (above, THE LOOP), the base's hook (base/render/pose.js clipLoop): a Common clip repeats
// (the base's rule for a hunter pose, null); a stance takes its clip's flag
pose.clipLoop = entry => (entry && entry.stance === true ? !!entry.loop : null);

// ---- the panels with nothing in this version: Weapon and Guild Info (the Guild Card is not read)
for (const el of [weaponClassSel, document.getElementById('platePanel')]){
  const sec = el && (el.closest ? el.closest('section.panel') || el : el);
  if (sec) sec.hidden = true;
}

// ---- Guild Info (base/ui/guild-panel.js): MHW's Guild Card is not read (game.js guildInfo), so no plate and no titles ---
const HUNTERS = [];
let hunterIndex = 0, hunterBusy = false, hunterRenaming = false, hunterBoot = true;
const guildPanel = createGuildPanel(GAME, {
  get HUNTERS(){ return HUNTERS; },
  get activeMounts(){ return activeMounts; },
  get figure(){ return 'hunter'; },
  get figureCenter(){ return figureCenter; },
  get hunterIndex(){ return hunterIndex; },
  get playerBone(){ return playerBone; },
  get renderer(){ return renderer; },
  get saveState(){ return saveState; },
  get scene(){ return scene; },
  get weaponClassSel(){ return weaponClassSel; },
});
const { applyPlateFile, paintPlate, plateFileState, plateUpdate, restorePlate } = guildPanel;

// ---- Capture (base/ui/capture.js) ------------------------------------------------------------------------------------------
const capturePanel = createCapture(GAME, {
  get camPanel(){ return camPanel; },
  get camera(){ return camera; },
  get captureName(){ return captureName; },
  get fx(){ return fx; },
  get head(){ return head; },
  get lightPanel(){ return lightPanel; },
  get renderFrame(){ return renderFrame; },
  get renderer(){ return renderer; },
  get setIcon(){ return setIcon; },
  get setLabel(){ return setLabel; },
});
const { recFrame } = capturePanel;
function captureName(ext){
  const who = (HUNTERS[hunterIndex] && HUNTERS[hunterIndex].name) || 'Hunter';
  return 'MHW ' + who + ' ' + new Date().toISOString().slice(0, 10) + '.' + ext;
}

// ---- the session, the look and the set file -------------------------------------------------------------------------------
// The look (lighting, effects, the Camera panel and the camera bar's settings) rides beside the hunter as `look`; the
// hunter slots as `hunters` / `hunter`; the chain as its own fields.
function lookState(){
  return Object.assign(lightPanel.save(), {
    postfx: fxPanel.save(),
    camera: { fov: +camera.fov.toFixed(2), lens: lensFileState(), orbitLocked: camPanel.orbitLocked,
              spinStep: camBar.spinStep, spinRev: camBar.spinRev, damp: controls.enableDamping,
              zoomCursor: !!controls.zoomToCursor, face: camPanel.faceLock, flySpeed: +fly.speed.toFixed(3),
              wire: camBar.wireOn, cursor: camBar.hideCursor, grid: camBar.floorGridOn } });
}
// every field type-guarded: a save is whatever the last version of the app wrote
function restoreLook(o){
  if (!o || typeof o !== 'object'){ lightPanel.apply('studio'); return; }
  if ((o.lightRig && typeof o.lightRig === 'object') || typeof o.lighting === 'string') lightPanel.restore(o);
  else lightPanel.apply('studio');
  if (o.postfx && typeof o.postfx === 'object') fxPanel.restore(o.postfx);
  const c = o.camera;
  if (!c || typeof c !== 'object') return;
  if (Number.isFinite(c.fov)) setFov(c.fov);
  if (c.lens && typeof c.lens === 'object') applyLens(c.lens);
  if (typeof c.orbitLocked === 'boolean') camPanel.orbitLocked = c.orbitLocked;
  if (typeof c.spinStep === 'number') camBar.spinStep = Math.max(0, c.spinStep | 0) % camBar.SPIN_STEPS.length;
  if (typeof c.spinRev === 'boolean') camBar.spinRev = c.spinRev;
  if (typeof c.damp === 'boolean') controls.enableDamping = c.damp;
  if (typeof c.zoomCursor === 'boolean') controls.zoomToCursor = c.zoomCursor;
  document.getElementById('camDamp').checked = controls.enableDamping;
  document.getElementById('camZoomCursor').checked = !!controls.zoomToCursor;
  if (typeof c.face === 'boolean') setFaceLock(c.face);
  if (Number.isFinite(c.flySpeed)) setFlySpeed(c.flySpeed);
  if (typeof c.wire === 'boolean') camBar.wireOn = c.wire;
  if (typeof c.cursor === 'boolean') camBar.hideCursor = c.cursor;
  if (typeof c.grid === 'boolean') camBar.floorGridOn = c.grid;
  paintOrbitLock(); camBar.paintSpin(); camBar.paintWire(); camBar.paintCursor(); camBar.paintFloorGrid();
}
// the hunter on screen as a set and a slot keep it: its state, with the pigment rows read off the panel
function hunterNow(){
  state.pig = pigStateOfRows(); state.pigDev = pigPanel.slotDevState(); colourState();
  return hunterOf(state);
}
function saveState(){
  if (restoring) return;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(Object.assign({ v: 2 }, hunterNow(), { look: lookState(), plate: plateFileState() },
      hunterSaveState(), animPanel.chainSaveState())));
  } catch (_) {}
}
function currentSet(){
  return { app: 'MHW Armor Viewer', version: 1, hunter: hunterNow(), lighting: lightPanel.fileState(),
           effects: fxPanel.save(), view: cameraState(), plate: plateFileState() };
}
const isSet = d => !!d && typeof d === 'object' && (d.app === 'MHW Armor Viewer' || (d.hunter && typeof d.hunter === 'object'));
// A set onto the page: the hunter, then its lighting and effects where it has them, then its view -- or, with none or
// { view: false }, a fresh framing of the hunter
async function applySet(d, opt){
  opt = opt || {};
  if (!d || typeof d !== 'object') d = {};
  Object.assign(state, hunterOf(d.hunter));
  paintArmorSelects(); paintHunterRows(); buildWeaponLists();
  applyPigRows(state.pig, state.pigDev);
  await refresh();
  applyPigRows(state.pig, state.pigDev);   // the Default rows again, now the pieces are worn
  await playPose();
  if (d.lighting && typeof d.lighting === 'object') lightPanel.applyFile(d.lighting);
  else if ((d.lightRig && typeof d.lightRig === 'object') || typeof d.lighting === 'string') lightPanel.restore(d);
  if (d.effects && typeof d.effects === 'object') fxPanel.restore(d.effects);
  if ('plate' in d || opt.plate) applyPlateFile(d.plate);
  if (!(opt.view !== false && applyCameraState(d.view))) frameAll();
}
const saveOpen = createSaveOpen(GAME, { currentSet, isSet, applySet: d => applyLoadedSet(d) });
async function applyLoadedSet(d){
  if (hunterBusy) return;
  hunterBusy = true; setLoading(true);
  try { await applySet(d, { plate: true }); } finally { hunterBusy = false; setLoading(false); }
  saveState();
}

// ---- hunter slots ---------------------------------------------------------------------------------------------------------------
// The MHGU Armor Viewer's hunter slots (the shared base's Hunter Slots panel). A slot is a named hunter, { name, set }.
// The set is what the page shows of that hunter: what it wears, its face, hair, pigment, motion and weapon (`hunter`,
// the shape of `state`), its lighting and effects, and its view. Switching banks the hunter on screen into its slot and
// applies the other; a slot without lighting, effects or a view keeps what is on screen and frames the hunter. A first
// visit starts with two slots: the default female hunter and the default male.
const hunterList = document.getElementById('hunterList');
const escHtml = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function freeHunterName(){
  for (let n = 1; ; n++){ const nm = 'Hunter ' + n; if (!HUNTERS.some(h => h.name === nm)) return nm; }
}
{
  const savedHunters = SAVED && SAVED.hunters, savedHunter = SAVED && SAVED.hunter;
  const valid = h => h && typeof h === 'object' && typeof h.name === 'string' && h.name.trim() &&
                     (h.set === null || (h.set && typeof h.set === 'object'));
  if (Array.isArray(savedHunters) && savedHunters.some(h => valid(h) && h.set)){
    for (const h of savedHunters) if (valid(h)) HUNTERS.push({ name: h.name.trim().slice(0, 40), set: h.set, fresh: !!h.fresh });
    hunterIndex = Number.isInteger(savedHunter) && HUNTERS[savedHunter] ? savedHunter : 0;
  } else {
    HUNTERS.push({ name: 'Hunter 1', set: null });          // banked from the page once it is dressed
    if (!savedAny)                                          // a first visit: the other body, untouched
      HUNTERS.push({ name: 'Hunter 2', set: { hunter: Object.assign(clone(DEFAULTS), { g: state.g === 'f' ? 'm' : 'f' }) }, fresh: true });
  }
}
// the view the slot on screen was left with, taken before anything banks over it; the boot puts it back
const bootView = HUNTERS[hunterIndex] && HUNTERS[hunterIndex].set ? HUNTERS[hunterIndex].set.view : null;
function bankHunter(){ if (!hunterBusy && !hunterBoot && HUNTERS[hunterIndex]) HUNTERS[hunterIndex].set = currentSet(); }
// what saveState writes: the slots with the one on screen freshly banked. A hoisted function, so saveState can name it
function hunterSaveState(){
  try {
    bankHunter();
    if (!hunterRenaming) paintHunters();
    return { hunters: HUNTERS.map(h => ({ name: h.name, set: h.set, fresh: h.fresh || undefined })), hunter: hunterIndex };
  } catch (_) { return {}; }
}
function paintHunters(){
  hunterList.innerHTML = HUNTERS.map((h, i) => {
    const g = i === hunterIndex ? state.g : (h.set && h.set.hunter && h.set.hunter.g) || 'f';
    return '<li class="' + (i === hunterIndex ? 'on' : '') + '" data-k="' + i + '" title="' + (i === hunterIndex ? 'The hunter on screen' : 'Switch to this hunter') + '">' +
           '<span class="n">' + (i + 1) + '.</span><span class="lab">' + escHtml(h.name) + '</span>' +
           '<span class="tag">' + (g === 'm' ? 'Male' : 'Female') + '</span></li>';
  }).join('');
  document.getElementById('hunterDelete').disabled = HUNTERS.length < 2;
}
async function switchHunter(k, opt){
  opt = opt || {};
  if (!HUNTERS[k] || (k === hunterIndex && !opt.force) || hunterBusy) return;
  if (!opt.noBank) bankHunter();     // before the busy flag goes up: the bank skips while busy
  hunterBusy = true;
  setLoading(true);
  try {
    const to = HUNTERS[k];
    hunterIndex = k; paintHunters();
    await applySet(to.set, { plate: true });
    delete to.fresh;
  } finally { hunterBusy = false; setLoading(false); }
  paintPlate();
  saveState();
}
hunterList.onclick = e => {
  const li = e.target && e.target.closest ? e.target.closest('li') : null;
  if (!li || hunterRenaming) return;
  switchHunter(+li.dataset.k);
};
// Copy: a new hunter, a copy of the one on screen
document.getElementById('hunterCopy').onclick = () => {
  if (hunterBusy) return;
  bankHunter();
  HUNTERS.push({ name: freeHunterName(), set: currentSet() });
  hunterIndex = HUNTERS.length - 1;
  paintHunters(); saveState();
};
// New: a hunter of this gender with every Hunter option on its default (GU's): the view's own settings -- the weapon in
// hand, the lighting, the effects and the camera -- stay as they are
document.getElementById('hunterNew').onclick = async () => {
  if (hunterBusy) return;
  bankHunter();
  const hunter = Object.assign(clone(DEFAULTS), { g: state.g, weapon: clone(state.weapon) });
  HUNTERS.push({ name: freeHunterName(), set: { hunter, view: cameraState() } });
  await switchHunter(HUNTERS.length - 1, { noBank: true });
};
document.getElementById('hunterRename').onclick = () => {
  const li = hunterList.querySelector('li.on'); if (!li || hunterRenaming) return;
  const lab = li.querySelector('.lab'), h = HUNTERS[hunterIndex];
  const inp = document.createElement('input'); inp.type = 'text'; inp.maxLength = 40; inp.value = h.name;
  hunterRenaming = true;
  lab.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const finish = keep => {
    if (done) return; done = true; hunterRenaming = false;
    const v = inp.value.trim();
    if (keep && v) h.name = v.slice(0, 40);
    paintHunters(); saveState();
  };
  inp.onkeydown = ev => { if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') finish(false); };
  inp.onblur = () => finish(true);
};
document.getElementById('hunterDelete').onclick = async () => {
  if (HUNTERS.length < 2 || hunterBusy) return;
  const h = HUNTERS[hunterIndex];
  if (!confirm('Delete ' + h.name + '? Its look is lost.')) return;
  HUNTERS.splice(hunterIndex, 1);
  const next = Math.min(hunterIndex, HUNTERS.length - 1);
  hunterIndex = -1;
  await switchHunter(next, { noBank: true, force: true });
};
// Reset: the defaults for the hunter on screen -- its gender kept, no armour, the first face and hairstyle, the starting
// motion, the Studio lighting, no effects and a fresh framing. It replaces a slot's look, so it asks first.
document.getElementById('resetBtn').onclick = async () => {
  if (hunterBusy) return;
  const h = HUNTERS[hunterIndex];
  if (!confirm('Reset ' + (h ? h.name : 'the hunter') + ' (' + (state.g === 'm' ? 'male' : 'female') + ') to the defaults? The current look is replaced.')) return;
  filterEl.value = '';
  hunterBusy = true; setLoading(true);
  try {
    await applySet({ hunter: Object.assign(clone(DEFAULTS), { g: state.g }), lighting: { preset: 'studio' }, effects: { preset: 'off' } },
                   { view: false });
  } finally { hunterBusy = false; setLoading(false); }
  saveState();
};

// ---- the loop ---------------------------------------------------------------------------------------------------------------
// one frame's pose and weapon (the loop's, and __view.tick's: checks run with the page hidden, where the loop stops)
function stepFigure(){
  if (pose.mixer){ pose.step(Object.values(mounted)); fitFacePosed(); }   // the helm's face scale, over the pose's head
  updateWeapon();                         // the weapon follows the bones the pose just set
}
addEventListener('resize', fitRenderer);
new ResizeObserver(fitRenderer).observe(viewport);
fitRenderer();
renderer.setAnimationLoop(() => {
  stepFigure();
  pigPanel.stepDeviant(performance.now() / 1000);   // a Rainbow pigment row steps (the game's own table and blend)
  fitPlanes(); updateDepthBias();
  animPanel.paintAnim(); animPanel.stepChainHold();
  lightPanel.step();                       // the key light's orbit
  if (camPanel.camMode === 'fly') stepFly(); else controls.update();   // update() would look at the target
  lightPanel.track(); head.position.copy(camera.position);
  renderFrame();
  recFrame();
});

// ---- the boot ---------------------------------------------------------------------------------------------------------------
restoreLook(SAVED && SAVED.look);
paintCamMode(); paintFlySpeed();
paintArmorSelects(); paintHunterRows(); buildWeaponLists();
applyPigRows(state.pig, state.pigDev);
await refresh();
applyPigRows(state.pig, state.pigDev);     // the Default rows take the worn pieces' own colours
await playPose();
animPanel.paintChain();
if (SAVED && SAVED.plate) restorePlate(SAVED.plate); else paintPlate();
frameAll();
// the slot on screen comes back with the view it was left with, as the MHGU Armor Viewer's does
if (bootView) applyCameraState(bootView);
restoring = false;
hunterBoot = false;
bankHunter(); paintHunters(); saveState();   // the hunter on screen into its slot, now that it is dressed
document.dispatchEvent(new Event('viewer-ready'));   // the side panels unlock (base/ui/shell.js)

Object.assign(window.__view, { DATA, WEAPONS, state, mounted, scene, camera, controls, world, pose, refresh, frameAll,
                  playPose, applyAllColours, renderer, setFocal, setFov, lookState, restoreLook, currentSet, applySet,
                  pigPanel, armorPanel, hunterPanel, animPanel, camPanel, camBar, lightPanel, fxPanel, guildPanel, saveOpen,
                  weaponPanel, slotPigment, pigmentOf, tick: stepFigure,
  weapon: { obj: () => weapon.obj, key: () => weapon.key, extras, place: updateWeapon, refresh: refreshWeapon,
            stance: stanceState, stanceNow, playing: nowPlaying, stances: stancesOfClass },
  hunters: { list: () => HUNTERS.map((h, i) => ({ name: h.name, g: i === hunterIndex ? state.g : (h.set && h.set.hunter && h.set.hunter.g) || null,
                                                   banked: !!h.set, fresh: !!h.fresh })),
             index: () => hunterIndex, switchTo: k => switchHunter(k) },
  aimPoint: () => camPanel.aimPoint(new THREE.Vector3()).toArray(),
});
