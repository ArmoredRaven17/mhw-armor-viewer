// One player model -- an armour piece, a face, its eye lenses or a hairstyle -- on the shared base's render modules
// (docs/base/render), built the way the MHW Monster Viewer's render/monster.js builds a monster (the material code is
// that file's, unchanged in what it decides).
//
// MHW's shading is NOT decoded. Each mesh is a plain three.js MeshStandardMaterial (metalness 0, roughness 1, double-
// sided: what MHW-Extract\tools\convert.py writes) with the material file's tAlbedoMap as its colour and tNormalMap as
// its normal map. The RMT, emissive and the shader's own parameters are not bound. From the material record
// (`extras.mrl`, MHW-Extract\tools\mrl3.py; INFERRED): a solid material cuts its albedo alpha at the record's
// reference (glTF MASK, set by the converter) except the skin / eye / edit-face shaders (NO_CUT), the blend-11 / 12 /
// 13 layers are blended, and a blend-2 layer (FakeSphere_Mt, the eye's reflection shell) is drawn as its sphere map added over
// the eye, as the Monster Viewer does. Vertex colours are never drawn (shader data, not a tint).
//
// Every piece is skinned to the player skeleton by MOD3 bone id: the build names each bone node "<index>:<id>" and
// armor.json pieces[].joints gives each skin joint's id, so the base's gid lookups (aim, pose) find the same bone on
// every piece (docs/base/render/skeleton.js).
import * as THREE from 'three';
import { loadGlb, getTexture } from '../base/render/assets.js';
import { skeletonClone } from '../base/render/skeleton.js';
import { allMats } from '../base/render/material.js';

export const pieceMats = [];

// material types drawn solid whatever their record's ref: skin, eyes and the edit-face (see loadPiece)
const NO_CUT = new Set(['PL_Skin_Mt', 'NPC_Skin_Mt', 'PL_Eye_Mt', 'NPC_Eye_Mt', 'PL_EditFace_Mt']);

// THE EYE'S COLOUR, as the game's PL_Eye_Mt pixel shader draws it (READ: system\shader\ShaderPackage.sdf, disassembled
// 2026-12-06): colour = lerp(albedo, albedo x fBaseMapFactor x 2, albedo alpha) -- the albedo's alpha is the iris, the
// white of the eye (alpha 0) keeps its own colour. The factor is the material's own (1, 1, 1 on the hunter's eyes)
// until the page sets an Eye Color (mat.userData.eye.colour, linear; docs/app.js applyHunterColours).
// WHICH EYE (INFERRED from where the mesh sits): the hunter faces +Z with +Y up, so the eye at +X is the LEFT eye.
// THE DYE MASK view (Raven, 2026-12-07: "only show the dyable regions as magenta, gray out the other regions"), in the
// GU app's colours (docs/base/render/material.js: grey = luma x 0.55, magenta 1, 0, 0.85). While dyeShow is 1 every
// material of every model is its own grey -- the armour, the innerwear, the skin, the face, the hair, the eyes -- and
// only the region the worn piece's pigment drives is magenta (dyeMaterial's uDyeOn, set by docs/app.js
// applyArmourColours: 1, 0 = region A, 0, 1 = region B, 0, 0 = nothing to dye).
export const dyeShow = { value: 0 };
const GREY = 'vec3( dot( diffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) ) * 0.55 )';
const GREY_MAP = '#include <map_fragment>\nif ( uDyeShow > 0.5 ) diffuseColor.rgb = ' + GREY + ';';
function greyMaterial(mat){
  mat.onBeforeCompile = sh => {
    sh.uniforms.uDyeShow = dyeShow;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uDyeShow;')
      .replace('#include <map_fragment>', GREY_MAP);
  };
  mat.customProgramCacheKey = () => 'mhw-grey';
}
const EYE_MAP = [
  '#ifdef USE_MAP',
  '  vec4 sampledDiffuseColor = texture2D( map, vMapUv );',
  '  diffuseColor.rgb *= mix( sampledDiffuseColor.rgb, sampledDiffuseColor.rgb * uEyeColor * 2.0, sampledDiffuseColor.a );',
  '#endif',
  'if ( uDyeShow > 0.5 ) diffuseColor.rgb = ' + GREY + ';'].join('\n');
function eyeMaterial(mat, mesh){
  const colour = { value: new THREE.Color(1, 1, 1) };
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const b = mesh.geometry.boundingBox;
  mat.userData.eye = { side: (b.min.x + b.max.x) > 0 ? 'l' : 'r', colour };
  mat.onBeforeCompile = sh => {
    sh.uniforms.uEyeColor = colour;
    sh.uniforms.uDyeShow = dyeShow;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uEyeColor; uniform float uDyeShow;')
      .replace('#include <map_fragment>', EYE_MAP);
  };
  mat.customProgramCacheKey = () => 'mhw-eye';
}

// THE ARMOUR'S PIGMENT, as the game's PL_Mt pixel shader draws it (READ: system\shader\ShaderPackage.sdf, disassembled
// 2026-12-07): for region A (the colour mask's red) then B (its green),
//   colour = lerp(colour, (albedo - ref + 1) x fAddColor.rgb, mask x fAddColor.a)
// where ref is the tone the region is painted on, kept in a corner of the albedo (extras.cmmRef, from its mip 2), and
// fAddColor.rgb is the game's colour number SQUARED (the page hands it over squared: docs/app.js applyArmourColours).
// Both start at intensity 0 = the piece as painted, which is what every material file holds. The shader's regions C
// and D (mask blue and alpha) are not driven: no colour for them is read.
// The dye mask view (above): grey, and magenta where the mask has the region uDyeOn names.
const DYE_HEAD = 'uniform sampler2D uDyeMask; uniform vec4 uDyeA; uniform vec4 uDyeB; uniform vec3 uDyeRefA; ' +
  'uniform vec3 uDyeRefB; uniform float uDyeShow; uniform vec2 uDyeOn;';
const DYE_MAP = [
  '#include <map_fragment>',
  '#ifdef USE_MAP',
  '{',
  '  vec3 dyeBase = diffuseColor.rgb;',
  '  vec4 dyeMask = texture2D( uDyeMask, vMapUv );',
  '  vec3 dyed = mix( dyeBase, ( dyeBase - uDyeRefA + 1.0 ) * uDyeA.rgb, dyeMask.r * uDyeA.a );',
  '  dyed = mix( dyed, ( dyeBase - uDyeRefB + 1.0 ) * uDyeB.rgb, dyeMask.g * uDyeB.a );',
  '  if ( uDyeShow > 0.5 )',
  '    dyed = mix( ' + GREY + ', vec3( 1.0, 0.0, 0.85 ), clamp( dyeMask.r * uDyeOn.x + dyeMask.g * uDyeOn.y, 0.0, 1.0 ) );',
  '  diffuseColor.rgb = dyed;',
  '}',
  '#else',
  'if ( uDyeShow > 0.5 ) diffuseColor.rgb = ' + GREY + ';',
  '#endif'].join('\n');
function dyeMaterial(mat, x, jobs){
  const lin = b => new THREE.Color().setRGB(b[0] / 255, b[1] / 255, b[2] / 255, THREE.SRGBColorSpace);
  const ref = Array.isArray(x.cmmRef) ? x.cmmRef : [[0, 0, 0], [0, 0, 0]];
  const u = { uDyeMask: { value: null }, uDyeA: { value: new THREE.Vector4(1, 1, 1, 0) },
              uDyeB: { value: new THREE.Vector4(1, 1, 1, 0) }, uDyeRefA: { value: lin(ref[0]) },
              uDyeRefB: { value: lin(ref[1]) }, uDyeShow: dyeShow, uDyeOn: { value: new THREE.Vector2(0, 0) } };
  mat.userData.dye = u;
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, u);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + DYE_HEAD)
      .replace('#include <map_fragment>', DYE_MAP);
  };
  mat.customProgramCacheKey = () => 'mhw-dye';
  jobs.push(getTexture(x.cmm, { linear: true }).then(t => { u.uDyeMask.value = t; }));
}

// rec: an armor.json pieces record { glb, joints }; ctx: { wire }
export async function loadPiece(rec, ctx){
  const gltf = await loadGlb(rec.glb, rec.glb);
  const root = skeletonClone(gltf.scene);
  const jobs = [], mats = [], made = new Map();
  root.traverse(o => {
    if (!(o.isMesh || o.isSkinnedMesh)) return;
    o.userData.part = o.userData.group | 0;
    o.frustumCulled = false;              // skinned: the bind-pose bounds say nothing once posed
    // one material per source material per mount (the loader's own is shared through the glb cache)
    const src = o.material;
    let mat = made.get(src);
    if (!mat){
      const x = src.userData || {};       // the material's extras: the pooled WebP of each bound map, `mrl`
      const mrl = x.mrl || {};
      if (mrl.blend === 2){
        const sphere = mrl.type === 'FakeSphere_Mt' && x.sphere;
        mat = sphere ? new THREE.MeshMatcapMaterial({ name: src.name }) : src.clone();
        Object.assign(mat, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
                             side: THREE.FrontSide });
        if (sphere) jobs.push(getTexture(x.sphere, { flipY: true }).then(t => { mat.matcap = t; mat.needsUpdate = true; }));
        mat.userData.layer = sphere ? 'sphere' : 'add';
      } else mat = src.clone();
      // THE BLENDED LAYERS: blend 11, 12 and 13 (each hairstyle's scalp layer -- the stubble of a shaved side, the hair
      // at the hairline and the parting -- and a face's painted facial hair). Blended over what is behind them and
      // never cut, whatever the glb says: the converter wrote blend 11 as solid, and drawn solid a hairline was a
      // black band and a shaved side a hard cap. INFERRED that 11 blends as 12 does (2026-12-07): the 30 blend-11
      // hair layers have the same graded albedo alpha as the 53 blend-12 ones (about a quarter of their vertices at
      // alpha 0, half to two thirds at 1) and many keep black under alpha 0. How 11, 12 and 13 differ is not read.
      if (mrl.blend === 11 || mrl.blend === 12 || mrl.blend === 13){
        mat.transparent = true; mat.depthWrite = false; mat.alphaTest = 0;
      }
      // the vertex colours are the shaders' data (PL_Hair_Mt's fVColorNormalBlend / fVertexAO read them; not a tint):
      // multiplied in as colour they turned the hair teal and, through their alpha, cut most of its strands away
      mat.vertexColors = false;
      // these shaders keep other data in the albedo's alpha, not coverage (INFERRED: graded on ~56% of skin texels;
      // cut at the record's ref it speckled the skin and removed the eye whites, keeping only the iris), so no cut
      if (NO_CUT.has(mrl.type)){ mat.alphaTest = 0; mat.transparent = false; }
      if (mrl.type === 'PL_Eye_Mt') eyeMaterial(mat, o);
      else if (mrl.type === 'PL_Mt' && x.cmm) dyeMaterial(mat, x, jobs);
      else if (!mat.userData.layer) greyMaterial(mat);     // (the added layers -- the eye's reflection -- stay as they are)
      mat.wireframe = !!(ctx && ctx.wire);
      // the face atlas (scripts/build_viewer.py albedoUV): the mesh's UVs scaled into one quadrant of the albedo, on a
      // copy of the cached texture so no other material takes the scale
      const auv = Array.isArray(x.albedoUV) ? x.albedoUV : null;
      if (x.albedo && mat.userData.layer !== 'sphere') jobs.push(getTexture(x.albedo).then(t => {
        if (auv){ t = t.clone(); t.repeat.set(auv[0], auv[1]); t.needsUpdate = true; mat.userData.ownMap = t; }
        mat.map = t; mat.needsUpdate = true; }));
      if (x.normal && mat.userData.layer !== 'sphere') jobs.push(getTexture(x.normal, { linear: true }).then(t => { mat.normalMap = t; mat.needsUpdate = true; }));
      made.set(src, mat);
      allMats.push(mat); pieceMats.push(mat); mats.push(mat);
    }
    o.material = mat;
  });
  await Promise.all(jobs);
  root.userData.joints = rec.joints || [];
  root.userData.mats = mats;
  // the rest pose, so "Bind Pose" can put a posed piece back (the pose driver writes the bones directly). The root itself
  // is left out: its transform is the page's placement onto the body (docs/app.js alignMounts), not a pose
  root.userData.bind = [];
  root.traverse(o => { if (o !== root) root.userData.bind.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]); });
  return root;
}

// Give a model's materials back when it leaves the scene (textures stay in the asset cache, shared between models)
export function releasePiece(root){
  if (!root) return;
  root.traverse(o => {
    if (!(o.isMesh || o.isSkinnedMesh)) return;
    const m = o.material;
    if (m){
      for (const list of [allMats, pieceMats]){ const i = list.indexOf(m); if (i >= 0) list.splice(i, 1); }
      if (m.userData.ownMap) m.userData.ownMap.dispose();
      m.dispose();
    }
  });
}

// put a model back exactly as it loaded
export function restoreBind(root){
  for (const [node, p, q, sc] of (root && root.userData.bind) || []){
    node.position.copy(p); node.quaternion.copy(q); node.scale.copy(sc);
  }
}
