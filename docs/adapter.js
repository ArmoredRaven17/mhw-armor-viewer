// THIS VIEWER'S DATA, MAPPED FOR THE SHARED BASE (docs/base; the plan: C:\\Coding Repos\\VIEWER-BASE-PLAN.md). The base's
// modules never read armor.json themselves: what they need comes through here. Each function reads the app's live
// objects through `app`, set once at the top of the page (setApp): DATA (armor.json), state (the hunter on screen),
// worn(slot) (the armour record worn there, or null). Forked from the MHFU Armor Viewer's adapter (2026-12-05).
let app = null;
export function setApp(a){ app = a; }

// THE ARMOUR'S PIGMENT (2026-12-07; Raven: "look over Armor Pigments and dye-able regions"; armor.json _about.dye).
// A piece has up to two dye-able regions, A and B (its colour mask's red and green; pieces[].dye = how much of the mask
// each covers), and the game's own record may give either a colour (armor[].sc, from common\pl\equip_scolor.evsc: an
// alpha piece's sets A, its beta's B). The player's ONE pigment drives the region armor[].dye names (INFERRED: the game's
// rule is not read). A row's Default is the game's own colour for that region where the record has one; with none the
// region is as painted and the row starts unticked.
export function dyeInfo(slot){
  const r = app.worn(slot);
  if (!r) return null;
  const piece = app.DATA.pieces[r[app.state.g]];
  const k = r.dye === 'b' ? 'b' : 'a';
  const cov = (piece && piece.dye) || [0, 0];
  return { rec: r, region: k, cover: cov[k === 'a' ? 0 : 1] || 0, def: (r.sc && r.sc[k]) || null };
}
const scHex = c => '#' + [0, 1, 2].map(i => Math.round(Math.min(1, Math.max(0, c[i])) * 255).toString(16).padStart(2, '0')).join('');
// (a region the record hands the hunter's Hair Color -- sc.hairA / hairB -- shows that colour; the swatch follows it
// when the piece is next changed)
export function defaultPigHex(slot){
  const d = dyeInfo(slot);
  if (!(d && d.cover > 0 && d.def)) return null;
  const hair = d.rec.sc[d.region === 'a' ? 'hairA' : 'hairB'] && app.hairHex && app.hairHex();
  return hair || scHex(d.def);
}
export function dyeable(slot){
  const d = dyeInfo(slot);
  if (!d) return { can: false, reason: 'Nothing is worn in this slot' };
  if (!(d.cover > 0)) return { can: false, reason: "This piece's color mask has no region " + d.region.toUpperCase() + ' to dye' };
  return { can: true };
}
export function colourSeries(){ return null; }

// ---- THE ARMOR LISTS (base/ui/armor-panel.js) ----
// One item per LOOK this gender draws: a model, the game's own colours for it and its dye-able region (armor[].sc /
// .dye -- a piece, its alpha and its beta share a model but the game colours them apart, 2026-12-07), named by every
// record with that look (a piece and its layered copy usually), valued by the first record's id, grouped by that record's rarity (armor.json
// `rar`, INFERRED: record +20 plus 1). The Type filter has no meaning in MHW (no Blademaster / Gunner pieces); the app
// hides it and every item fits every type.
const LABEL_NAMES = 4;
const itemLabel = names => (names.length <= LABEL_NAMES ? names.join(' / ')
  : names.slice(0, LABEL_NAMES).join(' / ') + ' (+' + (names.length - LABEL_NAMES) + ' more)');
export function armorOptions(slot){
  const g = app.state.g;
  const groups = new Map();
  for (const r of app.DATA.armor[slot]){
    if (!r[g]) continue;
    const key = r[g] + '|' + (r.dye || 'a') + '|' + (r.sc ? JSON.stringify(r.sc) : '');
    if (!groups.has(key)) groups.set(key, { id: r.id, model: r[g], rare: r.rar, ids: [], names: [] });
    const e = groups.get(key);
    e.ids.push(r.id);
    if (e.names.indexOf(r.name) < 0) e.names.push(r.name);
  }
  const out = [];
  for (const e of groups.values())
    out.push({ value: String(e.id), label: itemLabel(e.names), model: e.model, ids: e.ids, rare: e.rare,
               group: 'Rarity ' + e.rare });
  return out.sort((a, b) => a.rare - b.rare || a.ids[0] - b.ids[0]);
}
export function armorSpecials(){ return []; }
export function legacyModel(slot, v){
  const id = +v;
  if (!Number.isInteger(id) || id <= 0) return null;
  const r = app.DATA.armor[slot].find(x => x.id === id);
  return r ? r[app.state.g] || null : null;
}
export function tokenOfRecord(slot, id){
  if (!id) return 'none';                    // 0: nothing (armor.json ids are record index + 1)
  const o = armorOptions(slot).find(x => x.ids.indexOf(id) >= 0);
  return o ? o.value : 'none';
}

// ---- THE HUNTER PANEL'S LISTS (base/ui/hunter-panel.js) ----
// the hairstyles (one list for both genders), in file order (pl\hair\hairNNN), labelled Type NN.
//   THE FACE LIST IS THE CHARACTER CREATOR'S FACE TYPES (2026-12-06): the creator has ONE editable face a gender,
// face000, and its Face, Brow Type, Eyes, Nose and Mouth lists each move a set of that face's bones (face_edit.json,
// MHW-Extract\tools\convert_face_edit.py: READ from common\face_edit; which bones are which list is INFERRED from
// where they sit on the head). faceTypes(key) lists a part's types, "Type NN" (the creator's word, Type, and the
// type's number; it shows them as pictures); Type 01 is the face as modelled.
//   THE FACE MODEL is face000 alone (faceModel). The other folders of
// pl\<g>_face are not the character creator's face types (Raven, 2026-12-06: GU's face types "didn't change skin type or
// proportions"; "Some of these look more like cosmetics or DLC", "We may be mixing up NPC face models as well"): they are
// complete heads with their own skin, NPC shaders, their own hair or one armour set's textures (chars.heads), and the male
// face001 is the hunter's face with long pointed ears. They stay in armor.json for the day the set that wears each is
// read.
const pad2 = n => String(n).padStart(2, '0');
export function faceTypes(key){
  const fe = app.FACE_EDIT && app.FACE_EDIT[app.state.g];
  const part = fe && fe.parts.find(p => p.key === key);
  return part ? part.types.map((t, i) => ({ label: 'Type ' + pad2(i + 1) })) : [];
}
// the index, in armor.json chars.face / chars.eyes, of the hunter's own face model
export function faceModel(){
  return Math.max(0, (app.DATA.chars[app.state.g].face || []).findIndex(e => /_face000$/.test(e)));
}
export function charStyles(part){
  if (part === 'face') return faceTypes('face');
  return (app.DATA.chars[app.state.g][part] || []).map((e, i) => ({ label: 'Type ' + pad2(i + 1), rec: e }));
}
export function paintCount(){ return 0; }
// THE INNERWEAR: the two innerwear sets (armor.json inner), named by the game's layered records
// "Innerwear<ICON ALPHA>Layered Body" / "Innerwear<ICON BETA>..."
export function clothingOptions(){
  return [{ value: '0', label: 'Innerwear \u03b1' }, { value: '1', label: 'Innerwear \u03b2' }];
}
// THE POSE LIST (the Hunter panel's Pose select, GU's): every motion of the hunter's own lists (hm\common\mot,
// armor.json poses), one group per list, in file order. A list is labelled by its file name and a motion by its slot
// number, the game's own motion number: what each list is for is not read. Left out: the motions that rotate fewer than
// WHOLE_BODY of the 22 body bones (clips[].body) -- overlays for part of the body (co01_00: the fingers alone), which
// alone would leave the rest of the hunter in the bind pose.
const WHOLE_BODY = 20;
export function poseOptions(){
  const out = [];
  for (const p of (app.DATA.poses && app.DATA.poses[app.state.g]) || []){
    if (p.weapon !== undefined) continue;          // a weapon type's list: the Weapon panel's Stances, not Poses
    for (const c of p.clips)
      if (c.body >= WHOLE_BODY)
        out.push({ label: 'Motion ' + c.clip, group: p.label, src: p.label, clip: c.clip, dur: c.dur, list: p.id });
  }
  return out;
}
// a clip that poses the whole hunter (the rule above), for the Weapon panel's Stance list
export const wholeBody = c => c.body >= WHOLE_BODY;

// THE COLOUR SELECTOR'S SWATCHES: the character creator's own Color Presets (armor.json colors.presets = the game's
// common\face_edit\face_edit_palette.pal, 80 colours in file order; the game gives them no names). The Armor Pigment
// screen's own list is not read (the game files hold this one palette), so these are the only list.
export function pigmentSections(){
  const c = app.DATA.colors;
  return c && c.presets ? [{ label: 'Color Presets', colours: c.presets.map(hex => ({ hex, name: null })) }] : [];
}
export function pigmentColours(){ return []; }

export const classNameOf = c => (typeof c === 'string' ? c : c.name);
