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
import { initAssets, loadJson, loader, bust, poseCache, getTexture } from './base/render/assets.js';
import { setBiasUnitsPerStep } from './base/render/material.js';
import { PoseDriver } from './base/render/pose.js';
import { playerBone, gidBonesOf } from './base/render/skeleton.js';
import { createFloorGrid } from './base/render/grid.js';
import { loadPiece, releasePiece, restoreBind, dyeShow, paint, setAssetSites } from './render/piece.js?v=9';
import * as adapter from './adapter.js?v=8';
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
// the Weapon panel's class rows (game.weaponRows: none -- no per-class row is read yet)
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

// published, the textures and models are on their own Pages sites (render/piece.js assetUrl, scripts/publish_split.py);
// served from this machine they are local files. `?assets=sites` tries the published sites from a local page.
const PAGES_HOST = /\.github\.io$/.test(location.hostname) || /[?&]assets=sites\b/.test(location.search);
if (PAGES_HOST) setAssetSites(await loadJson('asset-sites.json').catch(err => { console.warn('asset-sites.json:', err); return null; }));

const DATA = await loadJson('armor.json');
// THE HUNTER'S COLOURS (armor.json `colors`, scripts/build_viewer.py build_colors): the game's skin tone map, each skin
// albedo's reference tone and the creator's Color Presets. The map's pixels are read once, for the Skin Tone row.
const COLORS = DATA.colors || null;
// THE CREATOR'S MAKEUP (armor.json `makeup`, scripts/build_viewer.py build_makeup): see THE MAKEUP TABS below
const MAKEUP = DATA.makeup || null;
var makeupReady = false;                  // (hoisted: applyHunterColours runs before the Makeup tabs are built)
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
// THE WEAPONS (weapons.json, scripts/build_viewer.py build_weapons): the 14 classes with their sheathed carry, every
// weapon of the game's tables and the models it draws. A page without the file has no Weapon panel.
const WEAPONS = await loadJson('weapons.json').catch(() => ({ classes: [], weapons: {}, models: {}, pieces: {}, forms: {} }));
const SLOTS = DATA.slots;                            // helm, body, arm, wst, leg

const MARGIN = 1.75;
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

// THE WEAPON CLASSES: weapons.json's, in GU's Guild Card order (base/ui/weapon-panel.js), each with its motion pack --
// the hunter's motions with that weapon type (armor.json poses, the pack marked `weapon`): the Stance list. `key` is
// that pack's id. A class with no weapons or no pack is not offered.
const W_CLASSES = orderClasses(
  WEAPONS.classes.filter(c => (WEAPONS.weapons[c.name] || []).length && (DATA.poses.f || []).some(x => x.id === c.list))
    .map(c => Object.assign({}, c, { key: c.list })), adapter.classNameOf);
const wClass = name => W_CLASSES.find(c => c.name === name) || null;

// A slot holds an ARMOUR RECORD id (armor.json: the record index + 1; 0 = nothing). A PIGMENT ROW is the shared base's
// (its colour for the worn piece's dye-able region, or 'default' = the game's own). cloth: the innerwear an empty slot shows (0 alpha, 1 beta).
// THE POSE: { list, clip } ('' = Bind Pose).
// THE WEAPON: { cls: the class's name ('' = none), model: the weapon's record id in its table (a string), drawn, stance:
// the stance's clip, attach: '' (the shared shape's field; nothing uses it here) }.
const PIG_DEFAULT = { helm: 'default', body: 'default', arm: 'default', wst: 'default', leg: 'default' };
// THE COLOURS (col): one per Hunter panel colour row, null = Default (the creator's first preset) or '#rrggbb'. skinXY: the
// Skin Tone's place on the game's skin tone map, [x, y] bytes as the game holds it, while the tone was picked there.
// mk: the three Makeups, in the creator's menu order -- null = the creator's first preset's, or the game's own values
// for one (THE MAKEUP TABS, below); their colours are col.mk1 - mk3.
const COLOUR_PARTS = ['skin', 'hair', 'eyeR', 'eyeL', 'mk1', 'mk2', 'mk3'];
const MK_BLANK = { t: 0, x: 0, y: 0, sx: 0, sy: 0, a: 1, r: 1, m: 0, l: 0 };
const MK_LIMITS = { x: [-1, 1], y: [-1, 1], sx: [-0.9, 4], sy: [-0.9, 4], a: [0, 1], r: [0, 1], m: [0, 1], l: [0, 1] };
function mkOf(v){
  if (!v || typeof v !== 'object' || !Number.isInteger(v.t) || v.t < 0 || v.t >= (MAKEUP ? MAKEUP.num.length : 1)) return null;
  const o = { t: v.t };
  for (const [k, [lo, hi]] of Object.entries(MK_LIMITS)){
    if (!Number.isFinite(v[k])) return null;
    o[k] = Math.min(hi, Math.max(lo, v[k]));
  }
  return o;
}
// THE DEFAULT POSE (Raven, 2026-12-08: "make the default pose Motion 1"): the Pose list's first entry -- the first whole-body
// motion of the hunter's first list (adapter.js poseOptions; co00_00 Motion 001) -- for a new or a Reset hunter. A saved
// hunter keeps the pose it was saved with, Bind Pose included.
const POSE_1 = (() => {
  for (const p of (DATA.poses && DATA.poses.f) || []){
    if (p.weapon !== undefined) continue;
    const c = p.clips.find(adapter.wholeBody);
    if (c) return { list: p.id, clip: c.clip };
  }
  return { list: '', clip: '' };
})();
const DEFAULTS = { g: 'f', type: 'all', helm: 0, body: 0, arm: 0, wst: 0, leg: 0, face: 0, hair: 0, cloth: 0,
                   brow: 0, eyes: 0, nose: 0, mouth: 0,
                   col: { skin: null, hair: null, eyeR: null, eyeL: null, mk1: null, mk2: null, mk3: null }, skinXY: null,
                   mk: [null, null, null],
                   lash: null,          // Eyelash Length 0 / 1 / 2; null = the creator's first preset's (lashNow)
                   pig: clone(PIG_DEFAULT), pigDev: [null, null, null, null, null],
                   pose: POSE_1,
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
  if (Array.isArray(h.mk) && h.mk.length === 3) o.mk = h.mk.map(mkOf);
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
                   stance: typeof w.stance === 'string' ? w.stance : '', attach: '' };
  }
  return o;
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
  // a Makeup's Color: the first preset's own for that Makeup (white where it has none: the game's blank)
  if (/^mk[123]$/.test(part)){
    const m = MAKEUP && MAKEUP.first[state.g] && MAKEUP.first[state.g][+part[2] - 1];
    return m && isHex(m.c) ? m.c : '#ffffff';
  }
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
  if (makeupReady) applyMakeup();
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
  const wrap = document.createElement('div'); wrap.className = 'field pig-board'; wrap.id = 'skinBoard';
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

// THE HUNTER PANEL'S TABS (Raven, 2026-12-08: "Looking over the MH Rise Armor Viewer, update the Hunter Panel"; the Rise
// Armor Viewer's buildHunterTabs, taken as it is where MHW has the rows). The base builds the Hunter panel as one column
// of rows (base/ui/hunter-tab.js, from game.js hunterRows); here the character creator's rows move into a strip of tabs
// with a pane each. WHICH TAB HOLDS WHAT is game.js hunterTabs: the creator's own menu, in its order. A row is moved by
// its input's id (the base wires its controls by id, so a moved row works as it did); a row no tab names stays where it
// was, above the strip (Gender and Pose: not the creator's menu); a tab with no row to show is not shown (a row the data
// has not got is hidden by paintHunterRows, so the tabs are counted again after it). The open tab is a view preference
// of its own (localStorage, like the base's), not part of a hunter.
const hunterBody = (el => el && el.closest('.panel-body'))(document.getElementById('genderSel'));
const HUNTER_TABS = GAME.hunterTabs || [];
const HUNTER_TAB_KEY = GAME.storagePrefix + '-hunter-tab';
let refreshHunterTabs = () => {};
function buildHunterTabs(){
  if (!hunterBody || !HUNTER_TABS.length) return;
  const esc_ = t => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const panes = HUNTER_TABS.map((t, k) => {
    const pane = document.createElement('div');
    pane.className = 'htab-pane'; pane.id = 'htabPane' + k; pane.hidden = true;
    pane.setAttribute('role', 'tabpanel'); pane.setAttribute('aria-labelledby', 'htab' + k);
    for (const r of t.rows || []){
      const el = document.getElementById(r), row = el && (el.closest('.field') || el.closest('.chk'));
      if (row && row.parentNode === hunterBody) pane.appendChild(row);
    }
    return pane;
  });
  const strip = document.createElement('div');
  strip.className = 'htabs'; strip.setAttribute('role', 'tablist'); strip.setAttribute('aria-label', 'Hunter');
  strip.innerHTML = HUNTER_TABS.map((t, k) => '<button type="button" class="htab" role="tab" id="htab' + k + '" aria-controls="htabPane' + k +
    '"' + (t.title ? ' title="' + esc_(t.title) + '"' : '') + '>' + esc_(t.label) + '</button>').join('');
  hunterBody.append(strip, ...panes);
  const tabs = [...strip.children];
  let open = 0;
  const showTab = (k, focus) => {
    open = k;
    tabs.forEach((b, i) => {
      b.setAttribute('aria-selected', String(i === k)); b.tabIndex = i === k ? 0 : -1;
      panes[i].hidden = i !== k;
    });
    if (focus && tabs[k]) tabs[k].focus();
    try { localStorage.setItem(HUNTER_TAB_KEY, String(k)); } catch (_) {}
  };
  strip.addEventListener('click', e => { const b = e.target.closest('.htab'); if (b) showTab(tabs.indexOf(b)); });
  // the tab strip's own keys: the arrows, Home and End move along the tabs that are shown
  strip.addEventListener('keydown', e => {
    const live = tabs.map((b, i) => i).filter(i => !tabs[i].hidden), at = live.indexOf(tabs.indexOf(document.activeElement));
    const to = { ArrowRight: live[(at + 1) % live.length], ArrowLeft: live[(at - 1 + live.length) % live.length], Home: live[0], End: live[live.length - 1] }[e.key];
    if (at < 0 || to == null) return;
    e.preventDefault(); showTab(to, true);
  });
  // a tab is shown while one of its rows is; the open tab gives way to the first shown one when its rows go
  refreshHunterTabs = () => {
    tabs.forEach((b, k) => { b.hidden = ![...panes[k].children].some(c => !c.hidden); });
    if (!tabs[open] || tabs[open].hidden) showTab(Math.max(0, tabs.findIndex(b => !b.hidden)));
  };
  try { open = +localStorage.getItem(HUNTER_TAB_KEY) || 0; } catch (_) {}
  showTab(tabs[open] ? open : 0);
  refreshHunterTabs();
}
buildHunterTabs();

// THE MAKEUP TABS (Raven, 2026-12-08: "Yes, build makeup"): the character creator's Makeup 1, 2 and 3, drawn as the
// game's face shader draws them (render/piece.js faceMaterial; armor.json `makeup` and its _about, scripts/
// build_viewer.py build_makeup). A Makeup is one of the creator's 44 designs -- makeup, scars, tattoos, war paint --
// put on the face's second UV set, in a colour, at a place and a size. The rows are the creator's own, in its words
// (READ: cm_chara_make_eng.gmd CHARA_MAKE_EDIT_TYPE "Type", LIST_COLOR "Color", EDIT_POSITION "Position", LIST_UPDOWN
// "Up/Down", LIST_LEFTRIGHT "Left/Right", EDIT_SIZE "Size", EDIT_TRANSPARENT "Transparency", EDIT_TEXTURE "Texture"
// with its ends "Matte" and "Glossy", LIST_PAINT_EMISSIVE "Luminescent").
//   WHICH MAKEUP IS WHICH LAYER (INFERRED from the creator's guide lines and the shader's order: A, then B, then C on
//   top): Makeup 1 "Upper Layer" = C, Makeup 3 "Middle Layer" = B, Makeup 2 "Lower Layer" = A.
//   A TYPE is the creator's number, 0 = none; its picture is the creator's own thumbnail (makeup.thumbs). Picking one
//   puts it where the creator does (READ: makeup.pos, face_edit_num.fpn) at its own size.
//   THE VALUES are the game's own (state.mk[i]: t Type, x / y position, sx / sy size, a the colour's alpha, r
//   roughness, m metal, l glow) so a hunter holds what the game's appearance holds. A row shows them the way a hand
//   reads them: Up/Down grows upward, Left/Right toward the screen's right (the game's X runs the other way), a Size
//   row shows how many times its own size the design is drawn (the game's number is a UV scale less one: -0.35 the
//   largest, 1 the smallest any preset or NPC holds -- makeup.size, the row's limits), Texture runs from Matte
//   (roughness 1) to Glossy (0). INFERRED: the rows' limits and directions, and that Transparency is the colour's
//   alpha with 1 solid (the Rise app's reading); the creator's own sliders are not read.
//   null = THE CREATOR'S FIRST PRESET's Makeup for the hunter's gender (the rule every Hunter row's Default follows);
//   the Color row's Default is that preset's colour. Metal is carried and not drawn (render/piece.js).
const MK_TABS = HUNTER_TABS.map((t, k) => [t, k]).filter(([t]) => Number.isInteger(t.makeup));
const MK_LAYER = [2, 0, 1];                // Makeup 1 -> layer C, Makeup 2 -> A, Makeup 3 -> B
const MK_TILE = 'display:block;width:100%;aspect-ratio:1;border-radius:4px;background-color:#222;background-repeat:no-repeat;';
const mkTile = t => MK_TILE + "background-image:url('" + bust(MAKEUP.thumbs[state.g]) + "');background-size:" +
  (MAKEUP.thumbs.cols * 100) + '% ' + (MAKEUP.thumbs.rows * 100) + '%;background-position:' +
  ((t % MAKEUP.thumbs.cols) / (MAKEUP.thumbs.cols - 1) * 100) + '% ' + (Math.floor(t / MAKEUP.thumbs.cols) / (MAKEUP.thumbs.rows - 1) * 100) + '%';
const mkLabel = t => t ? 'Type ' + t : 'None';
// the rows of a Makeup: [id suffix, label, min, max, step, read a row's value from a Makeup, write it back, its text]
const MK_ROWS = MAKEUP ? [
  ['Y', 'Position: Up/Down', -0.5, 0.5, 0.005, m => m.y, (m, v) => { m.y = v; }, m => m.y.toFixed(3)],
  ['X', 'Position: Left/Right', -0.5, 0.5, 0.005, m => -m.x, (m, v) => { m.x = -v; }, m => (-m.x).toFixed(3)],
  ['SY', 'Size: Up/Down', -MAKEUP.size[1], -MAKEUP.size[0], 0.01, m => -m.sy, (m, v) => { m.sy = -v; }, m => (1 / (1 + m.sy)).toFixed(2) + '\u00d7'],
  ['SX', 'Size: Left/Right', -MAKEUP.size[1], -MAKEUP.size[0], 0.01, m => -m.sx, (m, v) => { m.sx = -v; }, m => (1 / (1 + m.sx)).toFixed(2) + '\u00d7'],
  ['T', 'Transparency', 0, 1, 0.01, m => m.a, (m, v) => { m.a = v; }, m => m.a.toFixed(2)],
  ['G', 'Texture', 0, 1, 0.01, m => 1 - m.r, (m, v) => { m.r = 1 - v; }, m => (1 - m.r).toFixed(2), ['Matte', 'Glossy']],
  ['L', 'Luminescent', 0, 1, 0.01, m => m.l, (m, v) => { m.l = v; }, m => m.l.toFixed(2)],
] : [];
const MK_TITLES = { Y: 'up the face', X: 'across the face', SY: 'its height', SX: 'its width',
  T: "its color's alpha: 1 is solid", G: 'how sharp the light sits on it', L: 'the light it gives off' };
function mkNow(i){
  const f = MAKEUP && MAKEUP.first[state.g] && MAKEUP.first[state.g][i];
  return state.mk[i] || (f ? { t: f.t, x: f.x, y: f.y, sx: f.sx, sy: f.sy, a: f.a, r: f.r, m: f.m, l: f.l } : clone(MK_BLANK));
}
// the hunter's Makeups onto the face's shader (one set of uniforms: render/piece.js paint), and the gender's paint map
let paintMapOf = null;
function applyMakeup(){
  if (!MAKEUP) return;
  if (paintMapOf !== state.g){
    const g = paintMapOf = state.g;
    Promise.all([getTexture(MAKEUP.map[g].rgb, { linear: true }), getTexture(MAKEUP.map[g].a, { linear: true })]).then(([rgb, a]) => {
      if (paintMapOf === g){ paint.uPaintRGB.value = rgb; paint.uPaintA.value = a; }
    }).catch(e => console.warn('makeup: the paint map did not load', e));
  }
  for (let i = 0; i < 3; i++){
    const m = mkNow(i), L = MK_LAYER[i], n = MAKEUP.num[m.t] || 0;
    // the colour as the game hands it over: the bytes / 255, unconverted
    const hex = colourNow('mk' + (i + 1)) || '#ffffff';
    paint.uPaintNum.value[L] = n;
    paint.uPaintOff.value[L].set(m.sx, m.sy, m.x, m.y);
    paint.uPaintCol.value[L].set(parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255, m.t ? m.a : 0);
    paint.uPaintRough.value[L] = m.r;
    paint.uPaintEmit.value[L] = m.l;
    paint.uPaintNrm.value[L] = n >= MAKEUP.normal[0] && n <= MAKEUP.normal[1] ? 1 : 0;
  }
}
function paintMakeupGrid(i){
  const grid = document.getElementById('mk' + i + 'Grid');
  if (!grid || grid.style.display === 'none') return;
  const now = mkNow(i).t;
  grid.innerHTML = MAKEUP.num.map((n, t) => '<button type="button" data-t="' + t + '" title="' + mkLabel(t) + '" aria-pressed="' + (t === now) +
    '" style="padding:2px;border-radius:6px;cursor:pointer;background:transparent;color:inherit;border:2px solid ' +
    (t === now ? 'currentColor' : 'transparent') + '"><span style="' + mkTile(t) + '"></span></button>').join('');
}
function paintMakeup(){
  if (!MAKEUP || !MK_TABS.length) return;
  for (const [t] of MK_TABS){
    const i = t.makeup, m = mkNow(i);
    document.getElementById('mk' + i + 'Thumb').style.cssText = mkTile(m.t) + ';width:30px;flex:none';
    document.getElementById('mk' + i + 'Name').textContent = mkLabel(m.t);
    document.getElementById('mk' + i + 'Rows').hidden = !m.t;          // an empty Makeup shows no rows: nothing to move
    paintMakeupGrid(i);
    for (const [s, , , , , get, , text] of MK_ROWS){
      document.getElementById('mk' + i + s).value = String(get(m));
      document.getElementById('mk' + i + s + 'V').textContent = text(m);
    }
  }
  applyMakeup();
}
function buildMakeup(){
  for (const [t, k] of MK_TABS){
    const i = t.makeup, id = 'mk' + i, pane = document.getElementById('htabPane' + k);
    const colour = (el => el && el.closest('.field'))(document.getElementById('mk' + (i + 1) + 'Color'));
    if (!MAKEUP || !pane){ if (colour) colour.hidden = true; continue; }
    const esc_ = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const type = document.createElement('div');
    type.className = 'field';
    type.innerHTML = '<label for="' + id + 'Pick">Type</label>' +
      '<button type="button" id="' + id + 'Pick" class="btn" aria-expanded="false" title="' + esc_(t.label) +
      ': pick one of the character creator\'s makeup, scar and face paint designs, or None" style="display:flex;align-items:center;gap:8px;width:100%;text-align:left">' +
      '<span id="' + id + 'Thumb"></span><span id="' + id + 'Name" style="flex:1"></span><span aria-hidden="true">&#9662;</span></button>' +
      '<div id="' + id + 'Grid" style="display:none;grid-template-columns:repeat(' + MAKEUP.thumbs.cols + ',1fr);gap:2px;margin-top:6px;max-height:260px;overflow-y:auto"></div>';
    const rows = document.createElement('div');
    rows.id = id + 'Rows'; rows.className = 'htab-pane';
    rows.innerHTML = MK_ROWS.map(([s, label, min, max, step, , , , ends]) =>
      '<div class="field"><label for="' + id + s + '">' + esc_(label) + '<span id="' + id + s + 'V" style="float:right;font-variant-numeric:tabular-nums"></span></label>' +
      '<input type="range" id="' + id + s + '" min="' + min + '" max="' + max + '" step="' + step + '" title="' + esc_(t.label + ': ' + MK_TITLES[s]) + '">' +
      (ends ? '<div class="range-ends" aria-hidden="true"><span>' + esc_(ends[0]) + '</span><span>' + esc_(ends[1]) + '</span></div>' : '') + '</div>').join('');
    pane.prepend(type); pane.append(rows);
    if (colour) rows.prepend(colour);                    // the Color row sits with the Makeup it colours, under its Type
    const edit = fn => { const m = Object.assign({}, mkNow(i)); fn(m); state.mk[i] = m; paintMakeup(); saveState(); };
    const pick = type.querySelector('#' + id + 'Pick'), grid = type.querySelector('#' + id + 'Grid');
    pick.addEventListener('click', () => {
      const open = grid.style.display === 'none';
      grid.style.display = open ? 'grid' : 'none';
      pick.setAttribute('aria-expanded', String(open));
      paintMakeupGrid(i);
    });
    // a Type picked: the design at the creator's own place for it, at its own size
    grid.addEventListener('click', e => {
      const b = e.target.closest('button[data-t]');
      if (!b) return;
      const n = Math.max(0, Math.min(MAKEUP.num.length - 1, +b.dataset.t | 0));
      edit(m => { if (n !== m.t){ m.t = n; m.x = MAKEUP.pos[n][0]; m.y = MAKEUP.pos[n][1]; m.sx = m.sy = 0; } });
      refreshHunterTabs();
    });
    for (const [s, , , , , , set] of MK_ROWS)
      rows.querySelector('#' + id + s).addEventListener('input', e => edit(m => set(m, +e.target.value)));
  }
  makeupReady = true;
  paintMakeup();
  refreshHunterTabs();
}
buildMakeup();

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
  paintMakeup();
  refreshHunterTabs();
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
// THE WEAPON (weapons.json; MHW-Extract CLAUDE.md WEAPONS). A weapon is its MAIN part and, for seven classes, a SECOND
// part (the shield, the other blade, the scabbard, the quiver), each one or two models (a base model and its parts model
// are drawn in one place). Each is a piece of its own: its bone ids are the weapon's, not the hunter's, so it is no
// figure of the pose driver. WHERE A PART SITS is the game's own rule, READ from its code (0x14210b8f0), with no number
// of this page's and none per weapon:
//   The playing motion carries an ATTACH CODE on each of the hunter's two weapon joints, bones 30 and 47 (one in each
//   hand; the rig's nodes attach30 / attach47, MHW-Extract\tools\convert_player_anim.py): 2 = the main part is on this
//   joint, 3 = the second part, 4 = both. A part on a joint takes that joint's matrix, its axes normalised, nothing added.
//   A part on neither is SHEATHED: Joint(axes normalised) . T(pos) . Rz.Ry.Rx(rot) . S(scale), the class's carry record
//   (its joint is another hunter bone) plus the model's own adjustment (t3), added number by number.
// So where the weapon is drawn is no switch of this page's: a motion of the class's list (a Stance) holds it where its
// codes say, and the hunter's own motions (the Pose list) carry no code, which sheathes it.
//   THE PART'S OWN POSE (weapons.json forms): a weapon model's own motion list holds its two held poses -- motion 0 the
// part put away (the bow folded, the Long Sword pushed home in its scabbard, the Gunlance and the glaive turned over) and
// motion 1 the part in the hand. INFERRED from the lists (each list's motion 2 runs from pose 0 to pose 1, motion 3 back),
// not read from the game's code; a sheathed part takes pose 0, a part on a hand joint pose 1, with no blend between
// them. The lists' other motions (a class's own actions) are not played: which hunter motion plays which is not read.
const weaponClassSel = document.getElementById('weaponClass'), weaponModelSel = document.getElementById('weaponModel'),
      weaponDrawnSel = document.getElementById('weaponDrawn'), weaponPoseSel = document.getElementById('weaponPose');
const weaponFormSel = document.getElementById('weaponForm');             // the shared panel's Form row: not used here
const fieldOf = el => el.closest('.field');
// ONE ENTRY PER WEAPON (GU's list): the class's table, by rarity then the game's own order number (weapons.json)
const wRows = name => WEAPONS.weapons[name] || [];
const wRow = (name, id) => wRows(name).find(r => String(r.id) === String(id)) || null;
function buildWeaponLists(){
  const w = state.weapon, c = wClass(w.cls);
  weaponClassSel.innerHTML = '<option value="">— none —</option>' +
    W_CLASSES.map(x => '<option value="' + esc(x.name) + '">' + esc(x.name) + '</option>').join('');
  weaponClassSel.value = w.cls;
  const rows = c ? wRows(c.name) : [];
  if (c && !wRow(c.name, w.model) && rows.length) w.model = String(rows[0].id);
  // one entry a model (weapons.json weapons): its other names in the game are the option's tooltip
  weaponModelSel.innerHTML = rows.map(r => '<option value="' + r.id + '"' +
    (r.also ? ' title="' + esc('Also: ' + r.also.join(', ')) + '"' : '') + '>' + esc(r.name + ' (R' + r.rar + ')') + '</option>').join('');
  weaponModelSel.value = w.model;
  weaponDrawnSel.value = w.drawn ? '1' : '0';
  fieldOf(weaponModelSel).hidden = !c;
  fieldOf(weaponDrawnSel).hidden = !c;
  weaponPanel.paintRows(c ? c.key : '');
  w.attach = '';
  buildStanceList();
}
// parts: [{ obj, part }] -- part 0 the main, 1 the second; key: the model's (weapons.json models)
const weapon = { key: '', parts: [], rec: null, cls: null };
let weaponTicket = 0;
function unmountWeapon(){
  for (const p of weapon.parts){ world.remove(p.obj); releasePiece(p.obj); }
  weapon.parts = []; weapon.key = ''; weapon.rec = null; weapon.cls = null;
}
async function refreshWeapon(){
  const w = state.weapon, c = wClass(w.cls), row = c && wRow(c.name, w.model);
  const key = row ? row.model : '';
  if (key === weapon.key) return;
  const t = ++weaponTicket;
  if (!key){ unmountWeapon(); return; }
  const rec = WEAPONS.models[key];
  if (!rec){ noteError('no weapon model ' + key); unmountWeapon(); return; }
  const want = [...rec.main.map(k => [k, 0]), ...(rec.second || []).map(k => [k, 1])];
  const objs = await Promise.all(want.map(([k]) => loadPiece(WEAPONS.pieces[k], { wire: camBar.wireOn })));
  await bindRig(state.g);
  if (t !== weaponTicket){ objs.forEach(releasePiece); return; }
  unmountWeapon();
  weapon.parts = objs.map((obj, i) => ({ obj, part: want[i][1], form: undefined,
                                         nodes: new Map(gidBonesOf(obj).map(b => [b.gid, b.node])) }));
  for (const p of weapon.parts){ p.obj.visible = false; world.add(p.obj); }     // until its first placement (updateWeapon)
  weapon.key = key; weapon.rec = rec; weapon.cls = c;
}

// THE HUNTER'S JOINTS the weapon sits on, in the stage's own space: the pose driver's rig while a motion plays; with
// none (Bind Pose) the gender's rig as it loads -- every piece is modelled on that skeleton, so it is where they stand.
const bindRigs = {};
function bindRig(g){
  if (!bindRigs[g]){
    const packs = DATA.poses && DATA.poses[g];
    if (!packs || !packs.length) return Promise.resolve(null);
    bindRigs[g] = { map: null, job: loader.loadAsync(bust(packs[0].rig)).then(gl => {
      gl.scene.updateMatrixWorld(true);
      const m = new Map();
      gl.scene.traverse(o => { const k = leafGid(o.name); if (k !== null && o.parent) m.set(k, o.parent.matrixWorld.clone()); });
      bindRigs[g].map = m;
      return m;
    }).catch(e => { noteError('rig: ' + (e && e.message || e)); return null; }) };
  }
  return bindRigs[g].job;
}
const _wm = new THREE.Matrix4(), _wl = new THREE.Matrix4(), _wx = new THREE.Vector3(), _wy = new THREE.Vector3(),
      _wz = new THREE.Vector3(), _wp = new THREE.Vector3(), _wq = new THREE.Quaternion(), _ws = new THREE.Vector3(),
      _we = new THREE.Euler();
const D2R = Math.PI / 180, CM = 0.01;                  // the records are degrees and centimetres; the models metres
// hunter bone `gid`'s matrix with its axes normalised (the game's own step) -> out; false where it is not there
function hunterJoint(gid, out){
  let m = null;
  if (pose.mixer && pose.proxyBones){ const n = pose.proxyBones.get(gid); m = n ? n.matrixWorld : null; }
  else { const b = bindRigs[state.g]; if (!b){ bindRig(state.g); return false; } m = b.map ? b.map.get(gid) || null : null; }
  if (!m) return false;
  m.extractBasis(_wx, _wy, _wz);
  _wp.setFromMatrixPosition(m);
  out.makeBasis(_wx.normalize(), _wy.normalize(), _wz.normalize()).setPosition(_wp);
  return true;
}
// the playing motion's attach codes, [joint 30's, joint 47's]; 1 = nothing, where no motion plays or it has none
function attachCodes(){
  if (!pose.mixer) return [1, 1];
  const root = pose.mixer.getRoot(), a = root.getObjectByName('attach30'), b = root.getObjectByName('attach47');
  return [a ? a.scale.y : 1, b ? b.scale.y : 1];
}
// the game's own test (0x14210d360): the part's number within 0.1, or 4 (both parts) within 0.1
const onJoint = (v, want) => (v > want - 0.1 && v < want + 0.1) || (v > 3.9 && v < 4.1);
// where part `part` (0 main, 1 second) is this frame: 30 / 47 = on that hand joint, 0 = sheathed (joint 30 is asked first)
function partJoint(part, codes){
  const want = part ? 3 : 2;
  return onJoint(codes[0], want) ? 30 : onJoint(codes[1], want) ? 47 : 0;
}
// every frame, after the hunter's pose: each part where the game has it
function updateWeapon(){
  if (!weapon.parts.length) return;
  const c = weapon.cls, rec = weapon.rec, codes = attachCodes();
  for (const p of weapon.parts){
    const hand = partJoint(p.part, codes);
    let ok;
    if (hand) ok = hunterJoint(hand, _wm);
    else {
      const k = c.carry[p.part] || c.carry[0], t3 = (rec.t3 && rec.t3[p.part]) || null;
      ok = hunterJoint(k.joint, _wm);
      if (ok){
        const v = i => k.pos[i] + (t3 ? t3.pos[i] : 0), r = i => (k.rot[i] + (t3 ? t3.rot[i] : 0)) * D2R;
        _wl.compose(_wp.set(v(0) * CM, v(1) * CM, v(2) * CM), _wq.setFromEuler(_we.set(r(0), r(1), r(2), 'ZYX')),
                    _ws.setScalar(k.scale + (t3 ? t3.scale : 0)));
        _wm.multiply(_wl);
      }
    }
    p.obj.visible = !!ok;
    if (ok) _wm.decompose(p.obj.position, p.obj.quaternion, p.obj.scale);
    const F = WEAPONS.forms && WEAPONS.forms[p.part ? rec.form2 : rec.form];
    setForm(p, (F && (hand ? F.d : F.s)) || null);
  }
}
// a part's own bones in one of its two held poses (null: as modelled); set when it changes, not every frame
function setForm(p, form){
  if (p.form === form) return;
  p.form = form;
  restoreBind(p.obj);
  for (const [gid, t] of Object.entries(form || {})){
    const n = p.nodes.get(+gid);
    if (!n) continue;
    if (t.p) n.position.fromArray(t.p);
    if (t.r) n.quaternion.fromArray(t.r);
    if (t.s) n.scale.fromArray(t.s);
  }
}

// THE STANCE (the Weapon panel's, GU's): the class's own motions -- its list's whole-body clips (adapter.js wholeBody,
// the Pose list's rule) -- enabled while drawn; drawing with none picked takes the first (Raven: "If no Stance or Pose is
// selected, default to 1 for both"). The select's values are the clips' indices (the shared Animation panel's chain picks
// by index); the hunter keeps the clip's name. The game names none of its motions: "Stance N" is its place in the list,
// and the motion's own number is in the tooltip.
function stanceClips(){
  const c = wClass(state.weapon.cls), P = poseSet();
  const l = c && P && P.lists.find(x => x.id === c.key);
  return l ? l.clips.filter(adapter.wholeBody) : [];
}
const stanceLabel = i => 'Stance ' + (i + 1);
function buildStanceList(){
  const w = state.weapon, clips = stanceClips();
  if (w.stance && !clips.some(x => x.clip === w.stance)) w.stance = '';
  if (w.drawn && !w.stance && clips.length) w.stance = clips[0].clip;
  weaponPoseSel.innerHTML = clips.map((x, i) => '<option value="' + i + '" title="' + esc('Motion ' + x.clip + ', ' + x.dur.toFixed(2) + ' s') + '">' +
                                                esc(stanceLabel(i)) + '</option>').join('');
  const i = clips.findIndex(x => x.clip === w.stance);
  weaponPoseSel.value = i >= 0 ? String(i) : (clips.length ? '0' : '');
  weaponPoseSel.disabled = !w.drawn || !clips.length;
  fieldOf(weaponPoseSel).hidden = !wClass(w.cls);
}
weaponClassSel.onchange = async () => {
  if (!animPanel.chainDriving) animPanel.chainStop();
  state.weapon.cls = weaponClassSel.value; state.weapon.stance = '';      // a new class starts on its first stance
  const rows = wRows(state.weapon.cls);
  state.weapon.model = rows.length ? String(rows[0].id) : '';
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
const stancesOfClass = () => stanceClips().map((x, i) => ({ clip: x.clip, label: stanceLabel(i), loop: !!x.loop }));
const dummySel = () => ({});
const animPanel = createAnimationPanel(GAME, {
  pose,
  weapon: {
    poses: stancesOfClass,
    classJson: () => { const c = wClass(state.weapon.cls); return c ? { name: c.name } : null; },
    // GU's weapon gimmicks: none is read for MHW yet (no Form, Arrow or Kinsect)
    setForm(){}, step(){}, setArrow(){}, setKinsect: async () => {}, setKinsectElement(){},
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

// ---- the panels with nothing in this version: Guild Info (the Guild Card is not read); the Weapon panel where the page
// has no weapons.json
for (const el of [W_CLASSES.length ? null : weaponClassSel, document.getElementById('platePanel')]){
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
  weapon: { parts: () => weapon.parts, key: () => weapon.key, place: updateWeapon, refresh: refreshWeapon,
            codes: attachCodes, partJoint, playing: nowPlaying, stances: stancesOfClass, classes: W_CLASSES },
  hunters: { list: () => HUNTERS.map((h, i) => ({ name: h.name, g: i === hunterIndex ? state.g : (h.set && h.set.hunter && h.set.hunter.g) || null,
                                                   banked: !!h.set, fresh: !!h.fresh })),
             index: () => hunterIndex, switchTo: k => switchHunter(k) },
  aimPoint: () => camPanel.aimPoint(new THREE.Vector3()).toArray(),
});
