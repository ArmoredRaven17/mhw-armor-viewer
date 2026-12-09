r"""Build the MHW Armor Viewer's data from the converted game files.

    python ..\tools\convert_armor.py            # raw\pl\ -> ..\conv\armor\
    python scripts/build_viewer.py              # conv -> docs/
    python scripts/build_viewer.py --max 2048   # texture size cap (default 1024)
    python ..\tools\convert_player_anim.py      # raw\hm\common\mot -> ..\conv\player\
    python scripts/build_viewer.py --poses-only # only the motions: docs/poses and armor.json `poses`
    python ..\tools\convert_face_edit.py        # raw\common\face_edit -> ..\conv\player\face_edit.json
    python scripts/build_viewer.py --face-only  # only the character creator's face shapes: docs/face_edit.json
    python ..\tools\pkg.py extract "pl/*.evhl"     # each helm's face / hair rule, beside its model
    python scripts/build_viewer.py --helms-only # only that rule: docs/helms and armor.json `helms`
    python ..\tools\pkg.py extract "Assets/default_tex/skin_BM.tex" "common/face_edit/*"
    python scripts/build_viewer.py --colors-only # only the hunter's colours: docs/ui/skin_BM.png, armor.json `colors`
    python ..\tools\pkg.py extract "ui/chara_make/tex/thumb_paint*" "npc/*/mod/*.cmp"
    python scripts/build_viewer.py --makeup-only # only the creator's Makeup: docs/ui/paint_*, armor.json `makeup`
    python ..\tools\convert_weapon.py           # raw\wp\ -> ..\conv\weapon\
    python ..\tools\weapon_carry.py             # the exe's per-type carry records -> ..\conv\weapon\carry.json
    python scripts/build_viewer.py --weapons-only # only the weapons: docs/weapons.json, docs/models/wp, docs/wtex

Reads  ..\conv\armor\  <g>\plNNN_VVVV\<slot>.glb, <g>\face\faceNNN\*.glb, hair\hairNNN\*.glb, manifest.json, tex\*.png
       ..\raw\common\equip\armor.am_dat         the game's armour table (layout below)
       ..\raw\common\text\steam\armor_eng.gmd   the game's English armour names
       ..\raw\pl\<g>_equip\*\helm\mod\*.evhl, ..\raw\pl\hair\*\mod\*.mod3   each helm's face / hair rule (build_helms)
Writes docs/:
  models/<g>/<g>_<plNNN_VVVV>_<slot>.glb, models/<g>/<g>_faceNNN[_eyelens].glb, models/hair/hairNNN.glb
                    the converter's glb, textures out (they ship once, as WebP), bone nodes renamed "<index>:<bone id>"
                    (the shared base's player-bone contract), 8 influences folded to 4 (three.js skins with 4)
  tex/<md5[:16]>.webp  each unique texture once: albedo lossy q90 (exact), normal lossless
  armor.json        the armour lists, every piece, the faces and hairstyles (see `_about` inside)
  poses/<list>.glb, poses/rig_<g>.glb   the hunter's motion lists and the two rigs they play on (hard links to
                    ..\conv\player\, tools\convert_player_anim.py), listed in armor.json `poses`
  helms/<piece key>.json   a hair-showing helm's reshaping of each hairstyle (armor.json `helms`[key].fit)
  ui/skin_BM.png    the game's skin tone map (Assets\default_tex\skin_BM.tex, lossless), listed in armor.json `colors`
  ui/paint_<g>_rgb.png, ui/paint_<g>_a.png, ui/paint_thumb_<g>.webp   the face's paint map (its colour channels and its
                    alpha, apart, lossless) and the creator's Makeup thumbnails, listed in armor.json `makeup`
  weapons.json      the weapon classes, every weapon of the game's tables and the models they draw (build_weapons)
  models/wp/<cls>/<stem>.glb, wtex/<md5[:16]>.webp   the weapon models and their textures (their own folder, so the
                    armour build's clean-up of docs/tex never touches them)

THE ARMOUR TABLE, armor.am_dat (2026-12-05). Header 10 bytes: u8[4] 01 10 09 18, u16 0x5F, u32 record count (READ: the
count times 60 plus 10 is the file size). Records of 60 bytes; the fields this build uses, each INFERRED by fitting the
data (the exe's reader is not read):
  +0  u32  the record's index                     (0, 1, 2 ... in file order)
  +4  u16  sort order                             (a permutation within each slot; not used)
  +6  u8   variant: 0, 1, 2 -- the name's own <ICON ALPHA> / <ICON BETA> (1 / 2) on 99% of records
  +9  u8   kind: 0 armour, 2 layered, 1 and 3 the collaboration armour and layered (gender-locked sets)
  +10 u8   slot: 0 helm, 1 body, 2 arm, 3 wst, 4 leg, 5 charm
  +13 u16, +15 u16  the model folder pl%03d_%04d: 5,846 of 6,246 gender x record pairs name a folder that holds a
           model for that slot; the 400 others are DUMMY / HARDUMMY rows, a collaboration set's other gender, and
           head slots of sets with no head model -- nothing a player could see
  +20 u8   rarity - 1 (Leather 0, Alloy 1; Guild Palace beta+ 10): INFERRED from the progression of the sets
  +55 u16  the name's string index in armor_eng.gmd (AM_HEAD002_NAME 'Leather Headgear' = record 0)
Which gender may wear a piece is not read from the record: a gender gets the pieces whose folder holds that gender's
model (the collaboration sets are the only one-gender sets, kind 1 / 3).
"""
import argparse, datetime, hashlib, io, json, os, re, struct, sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
EXTRACT = os.path.dirname(REPO)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(EXTRACT, 'tools'))
from glbtools import glb_read, glb_write  # noqa: E402
import gmd  # noqa: E402
import tex  # noqa: E402

CONV = os.path.join(EXTRACT, 'conv', 'armor')
RAW = os.path.join(EXTRACT, 'raw')
DOCS = os.path.join(REPO, 'docs')
TEX = os.path.join(DOCS, 'tex')
SLOTS = ['helm', 'body', 'arm', 'wst', 'leg']
GENDERS = ['f', 'm']
# THE CLOTHING (what an empty chest, arms, waist or legs slot shows): the two innerwear sets, pl500 and pl501 -- the
# only sets with no head model, named by the game's layered records "Innerwear<ICON ALPHA>Layered Body" /
# "...<ICON BETA>..." (records 1256 / 1257). Which one the game draws for an empty slot is NOT read: the Hunter panel
# offers both, the first by default.
INNER = ['pl500_0000', 'pl501_0000']
ICONS = {'ALPHA': 'α', 'BETA': 'β', 'GAMMA': 'γ'}


def text_name(s):
    """The game's name with its inline icons as the Greek letters they draw, set off by a space from a letter on
    either side ("Rathalos Helm<ICON ALPHA>" -> "Rathalos Helm α", "Innerwear<ICON ALPHA>Layered Body" ->
    "Innerwear α Layered Body"; "+" stays attached)."""
    s = re.sub(r'(?<=[A-Za-z0-9"\'])<ICON', ' <ICON', s)
    s = re.sub(r'<ICON (ALPHA|BETA|GAMMA)>(?=[A-Za-z])', lambda m: ICONS[m.group(1)] + ' ', s)
    return re.sub(r'<ICON (ALPHA|BETA|GAMMA)>', lambda m: ICONS[m.group(1)], s).strip()


def read_table():
    d = open(os.path.join(RAW, 'common', 'equip', 'armor.am_dat'), 'rb').read()
    n = struct.unpack_from('<I', d, 6)[0]
    assert len(d) == 10 + 60 * n, 'armor.am_dat: size'
    path = os.path.join(RAW, 'common', 'text', 'steam', 'armor_eng.gmd')
    _, labels, _ = gmd.read(path)
    by_index = {v: k for k, v in gmd.label_index(path).items()}
    out = []
    for i in range(n):
        o = 10 + 60 * i
        slot = d[o + 10]
        if slot > 4:
            continue
        lab = by_index.get(struct.unpack_from('<H', d, o + 55)[0])
        name = labels.get(lab) or ''
        out.append({'id': i, 'slot': SLOTS[slot], 'name': text_name(name), 'label': lab, 'kind': d[o + 9],
                    'var': d[o + 6], 'rar': d[o + 20] + 1, 'did': struct.unpack_from('<H', d, o + 53)[0],
                    'model': 'pl%03d_%04d' % struct.unpack_from('<HH', d, o + 13)})
    return out


def webp(job):
    """(png path, kind, max side) -> (pooled name, w, h, bytes). The Monster Viewer's rule: albedo lossy q90 with
    exact=True (the RGB under alpha 0 is kept), normal lossless; over `max` downsized (Lanczos)."""
    src, kind, cap = job[:3]
    sub = job[3] if len(job) > 3 else 'tex'       # the pooled folder (the weapons keep their own: 'wtex')
    raw = open(src, 'rb').read()
    h = hashlib.md5(raw + ('|%s|%d' % (kind, cap)).encode()).hexdigest()[:16]
    name = '%s/%s.webp' % (sub, h)
    out = os.path.join(DOCS, name)
    im = Image.open(io.BytesIO(raw))
    w0, h0 = im.size
    if not os.path.exists(out):
        if max(w0, h0) > cap:
            k = cap / max(w0, h0)
            im = im.resize((max(1, round(w0 * k)), max(1, round(h0 * k))), Image.LANCZOS)
        tmp = out + '.%d.tmp' % os.getpid()
        if kind in ('normal', 'mask'):
            im.convert('RGB').save(tmp, 'WEBP', lossless=True, method=4)
        else:
            im.save(tmp, 'WEBP', quality=90, exact=True, method=4)
        try:
            os.replace(tmp, out)
        except PermissionError:
            # Windows: two sources with the same bytes pool to one name, and the other process holds it open
            if not os.path.exists(out):
                raise
            os.remove(tmp)
    return name, w0, h0, os.path.getsize(out)


def _acc(js, bin_, i):
    a = js['accessors'][i]
    bv = js['bufferViews'][a['bufferView']]
    dt = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}[a['componentType']]
    nc = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    isz = np.dtype(dt).itemsize
    off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    return np.array(np.ndarray((a['count'], nc), dt, bin_, off, (bv.get('byteStride', isz * nc), isz)))


def fold_influences(js, bin_):
    """8-influence primitives -> 4 (the Monster Viewer's build, unchanged): each vertex keeps its 4 largest weights,
    renormalised, over JOINTS_0 / WEIGHTS_0. Returns the largest weight any vertex lost."""
    lost = 0.0
    for m in js.get('meshes', []):
        for p in m['primitives']:
            a = p['attributes']
            if 'JOINTS_1' not in a:
                continue
            J = np.concatenate([_acc(js, bin_, a['JOINTS_0']), _acc(js, bin_, a['JOINTS_1'])], axis=1)
            W = np.concatenate([_acc(js, bin_, a['WEIGHTS_0']), _acc(js, bin_, a['WEIGHTS_1'])], axis=1)
            order = np.argsort(-W, axis=1)
            keep, drop = order[:, :4], order[:, 4:]
            lost = max(lost, float(np.take_along_axis(W, drop, 1).max(initial=0.0)))
            j4 = np.take_along_axis(J, keep, 1).astype(np.uint8)
            w4 = np.clip(np.take_along_axis(W, keep, 1), 0, None).astype(np.float32)
            w4 /= np.maximum(w4.sum(1, keepdims=True), 1e-12)
            for name, arr in (('JOINTS_0', j4), ('WEIGHTS_0', w4)):
                acc = js['accessors'][a[name]]
                bv = js['bufferViews'][acc['bufferView']]
                off = bv.get('byteOffset', 0) + acc.get('byteOffset', 0)
                raw = np.ascontiguousarray(arr).tobytes()
                bin_[off:off + len(raw)] = raw
            del a['JOINTS_1'], a['WEIGHTS_1']
    return lost


def joint_weights(js, bin_):
    """Total skin weight per joint index over the model (for the aim joints)."""
    tot = {}
    for m in js.get('meshes', []):
        for p in m['primitives']:
            a = p['attributes']
            if 'JOINTS_0' not in a:
                continue
            J, W = _acc(js, bin_, a['JOINTS_0']), _acc(js, bin_, a['WEIGHTS_0'])
            for j, w in zip(J.reshape(-1), W.reshape(-1)):
                tot[int(j)] = tot.get(int(j), 0.0) + float(w)
    return tot


# ---- THE ARMOUR PIGMENT (2026-12-07; Raven: "look over Armor Pigments and dye-able regions") ---------------------------
DYE_ABOUT = (
    "the armour's pigment. READ from the PL_Mt pixel shader (system\\shader\\ShaderPackage.sdf, tools/shdis.py "
    "CBMhMaterialPLLocal 4): colour = albedo x fBaseMapFactor; then for each of four regions X = A, B, C, D, in that "
    "order, colour = lerp(colour, (albedo x fBaseMapFactor - ref_X + 1) x fAddColorX.rgb squared, tColorMaskMap "
    "channel (r, g, b, a) x fAddColorX.a), where ref_X is the albedo sampled at UV (0,0), (1,0), (0,1), (1,1) of "
    "mip 2: the dye-able regions are painted on a reference tone kept in the albedo's corners (checked: a region's "
    "mean albedo sits within a few steps of its corner). Every material file leaves fAddColorA-D at 0.5, 0.5, 0.5, 0 "
    "(nothing): the game sets them. READ from common\\pl\\equip_scolor.evsc (the exe's cEquipVisualSColorParam: mDefId, "
    "mSColorA, mSColorB, mIsCopyHairColToSColorA / B, mIsTattoColA / B; five lists, one a slot): armor[].sc = that "
    "record's colours {a: [r, g, b, intensity], b: ..., hairA / hairB: 1 = the colour is the hunter's Hair Color, "
    "tatA / tatB: 1}, where set. INFERRED: mDefId = armor.am_dat +53 (u16; 2,793 of the file's 2,793 ids fit by slot); "
    "mSColorA goes to fAddColorA (mask red) and mSColorB to fAddColorB (mask green) -- 98% of the records that set a "
    "colour have that mask channel; the colour numbers are squared as the shader squares them. An alpha piece sets A, "
    "its beta B. armor[].dye = the region the player's ONE pigment drives, INFERRED: the only region the record gives "
    "a colour, else b for a beta record (am_dat +6 = 2) and a for any other; the game's rule is not read. pieces[].dye "
    "= [share of the mask's texels in region A, in region B] (0 = the piece has no such region). On each PL_Mt "
    "material with a mask of its own: extras.cmm = the mask (lossless), extras.cmmRef = [ref A, ref B] (the albedo's "
    "mip-2 corner texels, 0-255). Not read: fAddColorC / D (mask blue on 176 pieces), Rainbow, which hair materials a "
    "helm's mUseHairMatSColorA / B recolour, the tattoo colours."
)
CMM_DIR = os.path.join(EXTRACT, 'conv', 'armor', 'cmm')
_dye = {}


def _tex_mip(path, mip):
    """One mip of a .tex as an RGBA array (tools/tex.py decodes mip 0 only)."""
    d = open(path, 'rb').read()
    hd = tex.header(d)
    mip = min(mip, hd['mips'] - 1)
    w, h, fmt, off = max(1, hd['w'] >> mip), max(1, hd['h'] >> mip), hd['fmt'], hd['offsets'][mip]
    if fmt in tex.BCN:
        n, mode, bs = tex.BCN[fmt]
        im = Image.frombytes(mode, (w, h), d[off:off + ((w + 3) // 4) * ((h + 3) // 4) * bs], 'bcn', n)
    elif fmt in (7, 9):
        im = Image.frombytes('RGBA', (w, h), d[off:off + w * h * 4])
    else:
        raise ValueError('%s: TEX format %d' % (path, fmt))
    return np.asarray(im.convert('RGBA'))


def dye_maps(mm):
    """A PL_Mt material with a colour mask of its own -> (mask PNG, [ref A, ref B], [cover A, cover B]); else None."""
    b = mm.get('bound') or {}
    cm, al = b.get('tColorMaskMap'), b.get('tAlbedoMap')
    if mm.get('type') != 'PL_Mt' or not cm or not al or 'default_tex' in cm:
        return None
    if not ((mm.get('constants') or {}).get('CBMhMaterialPLLocal') or {}).get('bUseCMM', 1):
        return None
    key = (cm, al)
    if key not in _dye:
        src = os.path.join(RAW, cm.replace('\\', os.sep) + '.tex')
        alb = os.path.join(RAW, al.replace('\\', os.sep) + '.tex')
        if not (os.path.exists(src) and os.path.exists(alb)):
            _dye[key] = None
        else:
            m = _tex_mip(src, 0)
            cov = [round(float((m[..., c] > 16).mean()), 4) for c in (0, 1)]
            if not any(cov):
                _dye[key] = None
            else:
                os.makedirs(CMM_DIR, exist_ok=True)
                png = os.path.join(CMM_DIR, cm.replace('\\', '~') + '.png')
                if not os.path.exists(png) or os.path.getmtime(png) < os.path.getmtime(src):
                    Image.fromarray(np.ascontiguousarray(m[..., :3])).save(png)
                a2 = _tex_mip(alb, 2)
                refs = [[int(v) for v in a2[0, 0, :3]], [int(v) for v in a2[0, -1, :3]]]
                _dye[key] = (png, refs, cov)
    return _dye[key]


def read_scolor():
    """common\\pl\\equip_scolor.evsc -> one {mDefId: colours} a slot. Layout (the records' field names READ from the
    exe's cEquipVisualSColorParam; the sizes fit the file exactly): 01 10 09 18 'EVSC', u32 version 5, then five
    lists (helm, body, arm, wst, leg: INFERRED from their ids against armor.am_dat by slot), each u32 n and n x 44
    bytes { u32 0x54218DDA, u32 mDefId, f32 x 4 mSColorA, f32 x 4 mSColorB, u8 mIsCopyHairColToSColorA, u8 ...B,
    u8 mIsTattoColA, u8 mIsTattoColB }."""
    d = open(os.path.join(RAW, 'common', 'pl', 'equip_scolor.evsc'), 'rb').read()
    assert d[4:8] == b'EVSC' and struct.unpack_from('<I', d, 8)[0] == 5, 'equip_scolor.evsc: header'
    o, out = 12, []
    for _ in SLOTS:
        n = struct.unpack_from('<I', d, o)[0]
        o += 4
        lst = {}
        for i in range(n):
            assert struct.unpack_from('<I', d, o)[0] == 0x54218DDA, 'equip_scolor.evsc: record'
            did = struct.unpack_from('<I', d, o + 4)[0]
            a, b_ = struct.unpack_from('<4f', d, o + 8), struct.unpack_from('<4f', d, o + 24)
            fl = d[o + 40:o + 44]
            e = {}
            if a[3] > 0:
                e['a'] = [round(v, 4) for v in a]
            if b_[3] > 0:
                e['b'] = [round(v, 4) for v in b_]
            for k, v in zip(('hairA', 'hairB', 'tatA', 'tatB'), fl):
                if v:
                    e[k] = 1
            lst[did] = e
            o += 44
        out.append(lst)
    assert o == len(d), 'equip_scolor.evsc: size'
    return out


def dye_region(var, sc):
    a, b_ = bool(sc and sc.get('a')), bool(sc and sc.get('b'))
    if a != b_:
        return 'a' if a else 'b'
    return 'b' if var == 2 else 'a'


def repack(src_glb, bones, mats, jobs):
    """The converter's glb with its textures out (each material's albedo / normal / sphere map into `extras` as a
    pooled WebP, filled in after the pool runs) and its bone nodes renamed "<index>:<bone id>" from the manifest."""
    js, bin_ = glb_read(src_glb)
    bin_ = bytearray(bin_)
    lost = fold_influences(js, bin_)
    if lost > 0.05:
        print('  %s: folding 8 influences to 4 drops a weight of up to %.3f' % (src_glb, lost))
    ids = {b['i']: b['id'] for b in bones}
    for nd in js.get('nodes', []):
        m = re.match(r'^(\d+):\d+(_s)?$', nd.get('name', ''))
        if m:
            nd['name'] = '%s:%d%s' % (m.group(1), ids[int(m.group(1))], m.group(2) or '')
    imgs, texs = js.get('images', []), js.get('textures', [])
    folder = os.path.dirname(src_glb)
    pending = []
    dye_cov = [0, 0]
    for mat in js.get('materials', []):
        ex = mat.setdefault('extras', {})
        pbr = mat.get('pbrMetallicRoughness', {})
        for slot, ref, kind in (('albedo', pbr.pop('baseColorTexture', None), 'albedo'),
                                ('normal', mat.pop('normalTexture', None), 'normal')):
            if not ref:
                continue
            png = os.path.normpath(os.path.join(folder, imgs[texs[ref['index']]['source']]['uri'].replace('/', os.sep)))
            jobs.append((png, kind))
            pending.append((ex, slot, (png, kind)))
        # THE FACE ATLAS (READ from the PL_EditFace_Mt pixel shader, ShaderPackage.sdf, 2026-12-06): the albedo
        # (f_4set_BM) holds four faces in a 2 x 2 grid; the shader samples all four at the mesh's UV x 0.5 (+ 0 / 0.5,
        # constants in its code) and blends them by fFaceNormalBlend, (0, 0) on every face = the FIRST quadrant alone.
        # The page applies the 0.5 as the albedo's repeat. (An earlier note took the material's fAddColorUV, also
        # 0.5, 0.5, for this scale: fAddColorUV is the SKIN TONE's place in tSkinMap, see build_colors.)
        mm = mats.get(mat.get('name'), {})
        if mm.get('type') == 'PL_EditFace_Mt':
            ex['albedoUV'] = [0.5, 0.5]
        # THE PIGMENT'S MAPS (DYE_ABOUT): the colour mask and the two reference tones, on a PL_Mt with a mask of its own
        dm = dye_maps(mm)
        if dm:
            jobs.append((dm[0], 'mask'))
            pending.append((ex, 'cmm', (dm[0], 'mask')))
            ex['cmmRef'] = dm[1]
            dye_cov = [max(x, y) for x, y in zip(dye_cov, dm[2])]
        if ex.get('sphere', '').endswith('.png'):
            png = os.path.normpath(os.path.join(folder, ex['sphere'].replace('/', os.sep)))
            jobs.append((png, 'albedo'))
            pending.append((ex, 'sphere', (png, 'albedo')))
    for k in ('images', 'textures', 'samplers'):
        js.pop(k, None)
    # WHICH MESHES ARE DRAWN: MOD3 mesh flag BIT 0 (2026-12-07; Raven: "Double check the hair styles, some appear to have
    # some issues"). convert.py sorts the meshes by flag bit 1 (under "model" / under "damage"), the monsters' rule, and
    # this build took bit 1 for "shown by default" until now. On the player models bit 1 is NOT visibility (INFERRED
    # from a census of all 2,527 player models' top-LOD meshes; the community's MOD3 template calls the field
    # shadowCast): 8,251 of 8,262 armour meshes are 0x13 and the 10 that are 0x11 are tiny (4-108 vertices); every
    # hairstyle's blended scalp layer is 0x11 / 0x1d; hair038's curls (9,876 vertices) and hair015's (33,108) are 0x11
    # while hair038's ONLY bit-1 mesh is a 228-vertex hull with flag 0x12 -- bit 0 clear: a shadow caster that is not
    # drawn; a face's eyelashes (groups 100-102) and facial hair (200-253) and the whole eye lens model are 0x11. So:
    # bit 0 = drawn, bit 1 = casts a shadow. Every bit-0 mesh goes under "model"; the rest stay parked under "damage",
    # outside the one scene shipped (GLTFLoader gives a node one parent, so two scenes sharing "model" would leave the
    # first empty). Which GROUPS show (a face's eyelash length and facial hair) is the page's (docs/app.js faceGroups).
    by_name = {nd.get('name'): i for i, nd in enumerate(js.get('nodes', []))}
    if 'model' in by_name and 'damage' in by_name:
        rn, dn = js['nodes'][by_name['model']], js['nodes'][by_name['damage']]
        drawn = lambda c: 'mesh' not in js['nodes'][c] or (js['nodes'][c].get('extras') or {}).get('flags', 1) & 1
        both = rn.get('children', []) + dn.get('children', [])
        rn['children'] = [c for c in both if drawn(c)]
        dn['children'] = [c for c in both if not drawn(c)]
    js['scenes'] = js.get('scenes', [])[:1]
    js['scene'] = 0
    joints = [{'gid': ids[int(re.match(r'^(\d+):', js['nodes'][j]['name']).group(1))], 'leaf': True}
              for j in (js.get('skins') or [{}])[0].get('joints', [])]
    shown = set()
    stack = list(js['scenes'][0]['nodes']) if js.get('scenes') else []
    while stack:
        n = stack.pop()
        shown.add(n)
        stack.extend(js['nodes'][n].get('children', []))
    tris = sum(js['accessors'][p['indices']]['count'] // 3 for n in shown if 'mesh' in js['nodes'][n]
               for p in js['meshes'][js['nodes'][n]['mesh']]['primitives'])
    return js, bin_, pending, {'joints': joints, 'tris': tris, 'dye': dye_cov if any(dye_cov) else None}


def is_edit_face(js):
    """A model drawn with the hunter's edit-face shader (PL_EditFace_Mt): the hunter's own face."""
    return any(((m.get('extras') or {}).get('mrl') or {}).get('type') == 'PL_EditFace_Mt' for m in js.get('materials', []))


def build_poses():
    """The hunter's motions into docs/poses (hard links, a copy where the drive refuses) -> armor.json `poses`:
    per gender, one pack per motion list {id, label (the list's file name), file, rig, clips [{clip, dur, loop,
    body}]}. The lists are the same for both genders; the rig is the gender's."""
    import shutil
    src = os.path.join(EXTRACT, 'conv', 'player')
    aj = os.path.join(src, 'anim.json')
    if not os.path.exists(aj):
        return {g: [] for g in GENDERS}
    am = json.load(open(aj, encoding='utf-8'))
    out = os.path.join(DOCS, 'poses')
    os.makedirs(out, exist_ok=True)

    def ship(rel_src, name):
        a, b = os.path.join(src, rel_src.replace('/', os.sep)), os.path.join(out, name)
        if os.path.exists(b):
            os.remove(b)
        try:
            os.link(a, b)
        except OSError:
            shutil.copyfile(a, b)
        return 'poses/' + name
    rigs = {g: ship(am['rigs'][g]['glb'], 'rig_%s.glb' % g) for g in GENDERS}
    packs = []
    for l in am['lists']:
        packs.append({'id': l['stem'], 'label': l['stem'], 'file': ship(l['glb'], l['stem'] + '.glb'),
                      'clips': [{'clip': c['clip'], 'dur': c['dur'], 'loop': c['loop'], 'body': c['body']} for c in l['clips']]})
        if 'weapon' in l:
            packs[-1]['weapon'] = l['weapon']
    keep = set(os.path.basename(x['file']) for x in packs) | set(os.path.basename(r) for r in rigs.values())
    for f in os.listdir(out):
        if f not in keep:
            os.remove(os.path.join(out, f))
    print('poses: %d lists, %d clips, %.1f MB' % (len(packs), sum(len(x['clips']) for x in packs),
                                               sum(os.path.getsize(os.path.join(out, f)) for f in os.listdir(out)) / 1e6))
    return {g: [dict(x, rig=rigs[g]) for x in packs] for g in GENDERS}


POSES_ABOUT = ("the hunter's motions (hm\\common\\mot, tools\\convert_player_anim.py): per gender, one pack per motion "
               "list -- id / label = the list's file name, file = its clips (one glTF animation per motion, named by its "
               "slot), rig = the gender's rig the clips bind to by bone id, clips = {clip, dur, loop (READ: the motion's "
               "loop frame >= 0), body (how many of the 22 body bones it rotates)}. 60 frames a second, INFERRED. A pack "
               "with `weapon`: NN is hm\\wp\\wpNN's list, the hunter's motions with weapon type NN (the Weapon panel's "
               "Stances, not Poses). Every clip may drive the rig's nodes attach30 / attach47: their scale y is the "
               "game's attach code for the hand joints 30 / 47 (1 nothing, 2 the main weapon part, 3 the second, 4 both).")


# ---- WHAT A WORN HELM DOES TO THE FACE AND THE HAIR: <helm>.evhl, beside every helm model (2026-12-06) ----
# The file is the game's rEquipVisualHelm resource, the class cEquipVisualHelmParam. READ: the class's property names
# and their Japanese captions are in the exe (.rdata 0x30b2ba8 .. 0x30b2da8, in this order), and the file is those
# properties serialised in that order -- every size below is checked on all 518 files:
#   +0x00 u8[4] 01 10 09 18, 'EVHL', u32 37 (the version)
#   +0x0C f32[3] mFaceJointScale        "face scale" (kao sukeeru): 1,1,1 on 355 helms; 0.7,0.8,0.6 on 64; 0.1 / 0.05 on
#                                       the full masks (Faux Felyne, Wiggler Head): the game shrinks the face inside a
#                                       helm that covers it -- it has no "hide the face" switch
#   +0x18 f32[3] mFaceJointScaleMantle  "face scale (mantle)": 1,1,1 on 513
#   +0x24 u8     mDrawDuringMeal        "shown during a meal"
#   +0x25 u8[54] mDrawBeard             "beard": one flag a facial hair mesh (INFERRED: the edit face has 54 facial hair
#                                       mesh groups, 200 .. 253, two a type; the first of each pair is always 1)
#   +0x5B u8     mDrawBeardAllOff       "show no beard at all"
#   +0x5C u8     mDrawHair              "show the hair": 235 of 518
#   +0x5D u8     mDrawTorso             "show the torso" (toruso: the display mannequin; off on the 158 helms that
#                                       enclose the whole head, 156 of which also scale the face)
#   +0x5E u32 n, then n x 753 bytes     mHairJointData, one record a hairstyle: u32 0x17A346B2, u32 hairId (the
#                                       pl\hair\hairNNN number), u8 enableHairChain (the hair's physics chain),
#                                       f32[31][3] hairJointPos, f32[31][3] hairJointScale
#   then u8 mUseHairMatSColorA, u8 mUseHairMatSColorB ("apply S colour A / B to the hair material")
# hairJointPos / hairJointScale: slot i is the hairstyle's bone id 110 + i (INFERRED, and checked: on the records that
# leave a hairstyle alone the positions equal that hair model's own local bone positions, to 0.02 cm; a hairstyle whose
# ids skip a number matches by id, not by order). The position is the bone's LOCAL one (cm), the scale the bone's own:
# the game tucks a hairstyle under a helm by moving its control bones and scaling the strands it wants gone to 0.1 or
# 0.01. Slots past the hairstyle's own bones hold leftovers and are not used.
EVHL_SLOTS, EVHL_REC, EVHL_JOINT0 = 31, 753, 110


def read_evhl(path):
    d = open(path, 'rb').read()
    assert d[:8] == b'\x01\x10\x09\x18EVHL' and struct.unpack_from('<I', d, 8)[0] == 37, path
    n = struct.unpack_from('<I', d, 0x5E)[0]
    assert len(d) == 0x62 + n * EVHL_REC + 2, path
    hair = {}
    for i in range(n):
        o = 0x62 + i * EVHL_REC
        sig, hid, chain = struct.unpack_from('<IIB', d, o)
        assert sig == 0x17A346B2, path
        a = np.frombuffer(d, '<f4', EVHL_SLOTS * 6, o + 9).reshape(2, EVHL_SLOTS, 3)
        hair[hid] = (chain, a[0], a[1])          # a hair id listed twice (none is): the last stands
    return {'face': struct.unpack_from('<3f', d, 0x0C), 'mantle': struct.unpack_from('<3f', d, 0x18), 'meal': d[0x24],
            'beard': bytes(d[0x25:0x5B]), 'beardOff': d[0x5B], 'drawHair': d[0x5C], 'torso': d[0x5D], 'hair': hair}


HELMS_ABOUT = ("what each helm does to the face and the hair, from its own <helm>.evhl (the game's cEquipVisualHelmParam; "
               "layout and names in scripts/build_viewer.py, READ from the exe's property names): per helm piece key -- "
               "hair 1 / 0 = mDrawHair (the hairstyle is drawn or not); face = mFaceJointScale where it is not 1,1,1 "
               "(the scale the game puts on the face's head joint to shrink it inside the helm); beardOff = "
               "mDrawBeardAllOff; beard = mDrawBeard, 54 flags as a string, where any is 0; torso 0 = mDrawTorso off "
               "(the display mannequin); fit = the file of mHairJointData for the hairstyles this helm reshapes: "
               "{hair number: [bone id, x, y, z (the bone's local position, metres), sx, sy, sz (its scale), ...]}, "
               "only the bones the record moves or scales.")


def build_helms(pieces):
    """armor.json `helms` and docs/helms/<piece key>.json (HELMS_ABOUT) from raw\\pl\\<g>_equip\\*\\helm\\mod\\*.evhl."""
    from mod3 import Mod3
    bind = {}                                    # hair number -> {bone id: local position, cm}
    hd = os.path.join(RAW, 'pl', 'hair')
    for h in sorted(os.listdir(hd)) if os.path.isdir(hd) else []:
        p = os.path.join(hd, h, 'mod', h + '.mod3')
        if os.path.exists(p):
            m = Mod3(p)
            bind[int(h[4:])] = {b['id']: m.local[b['index']][3, :3].astype(np.float64) for b in m.bones}
    out_dir = os.path.join(DOCS, 'helms')
    os.makedirs(out_dir, exist_ok=True)
    helms, keep, n_rec, n_bad = {}, set(), 0, 0
    for key in sorted(pieces):
        mt = re.match(r'^([fm])_(pl(\d{3}_\d{4}))_helm$', key)
        if not mt:
            continue
        g, folder, num = mt.groups()
        p = os.path.join(RAW, 'pl', g + '_equip', folder, 'helm', 'mod', '%s_helm%s.evhl' % (g, num))
        if not os.path.exists(p):
            continue
        e = read_evhl(p)
        rec = {'hair': int(e['drawHair'])}
        if max(abs(x - 1) for x in e['face']) > 1e-4:
            rec['face'] = [round(float(x), 4) for x in e['face']]
        if e['beardOff']:
            rec['beardOff'] = 1
        if any(b == 0 for b in e['beard']):
            rec['beard'] = ''.join('1' if b else '0' for b in e['beard'])
        if not e['torso']:
            rec['torso'] = 0
        if e['drawHair']:
            fit = {}
            for hid, (chain, pos, scl) in sorted(e['hair'].items()):
                b = bind.get(hid)
                if not b:
                    continue                     # a record for a hairstyle with no model (hair018)
                row = []
                for i in range(EVHL_SLOTS):
                    bp = b.get(EVHL_JOINT0 + i)
                    if bp is None:
                        continue
                    if not (np.isfinite(pos[i]).all() and np.isfinite(scl[i]).all()):
                        n_bad += 1
                        continue
                    if np.abs(pos[i] - bp).max() < 0.02 and np.abs(scl[i] - 1).max() < 1e-4:
                        continue                 # as the hair model has it
                    row += [EVHL_JOINT0 + i] + [round(float(x) * 0.01, 5) for x in pos[i]] + [round(float(x), 4) for x in scl[i]]
                if row:
                    fit[str(hid)] = row
                    n_rec += 1
            if fit:
                rec['fit'] = 'helms/%s.json' % key
                keep.add(key + '.json')
                with open(os.path.join(out_dir, key + '.json'), 'w', encoding='utf-8', newline='\n') as f:
                    json.dump(fit, f, separators=(',', ':'))
        helms[key] = rec
    for f in os.listdir(out_dir):
        if f not in keep:
            os.remove(os.path.join(out_dir, f))
    print('helms: %d with a rule (hair drawn on %d, face scaled on %d, no beard on %d); %d fit files, %d hairstyle '
          'records, %.1f MB; %d non-finite joints skipped' % (
              len(helms), sum(1 for r in helms.values() if r['hair']), sum(1 for r in helms.values() if 'face' in r),
              sum(1 for r in helms.values() if r.get('beardOff')), len(keep), n_rec,
              sum(os.path.getsize(os.path.join(out_dir, f)) for f in os.listdir(out_dir)) / 1e6, n_bad))
    return helms


SKIN_TYPES = ('PL_Skin_Mt', 'PL_EditFace_Mt')
COLORS_ABOUT = ("the hunter's colours as the game's shaders apply them (READ: the pixel shaders of system" + '\\' + "shader" + '\\' +
                "ShaderPackage.sdf, disassembled 2026-12-06). skin: PL_Skin_Mt and PL_EditFace_Mt draw saturate(tSkinMap("
                "fAddColorUV) x tAlbedoMap x fBaseMapFactor / max(tAlbedoMap at UV (0, 0), 1e-4)): the albedo is painted on "
                "one reference tone, kept in its first texel, and the shader swaps that tone for the one the skin map has "
                "at fAddColorUV. map = the skin map (Assets" + '\\' + "default_tex" + '\\' + "skin_BM, 256 x 256, lossless); uv = "
                "the materials' own fAddColorUV (0.5, 0.5 on every one); ref = each skin albedo's first texel [r, g, b] "
                "(sRGB bytes of the converted PNG) by its pooled texture name. INFERRED: the character's Skin Tone (two "
                "bytes of the appearance, 0x84 / 0x85 of a creator preset) sets fAddColorUV as byte / 255; the (0, 0) "
                "sample reads the first texel alone (its sampler is not read). presets = common" + '\\' + "face_edit" + '\\' +
                "face_edit_palette.pal ('PAL', u32 0, 80 RGBA: 20 colours x 4 shades), the creator's Color Presets "
                "(INFERRED from the file's name and place). hair: PL_Hair_Mt draws tAlbedoMap x fBaseMapFactor; eye: "
                "PL_Eye_Mt draws lerp(albedo, albedo x fBaseMapFactor x 2, albedo alpha), the alpha being the iris. "
                "INFERRED: the Hair Color and the Eye Colors arrive as fBaseMapFactor, converted from sRGB. first = the "
                "colours of the character creator's FIRST PRESET a gender (stage" + '\\' + "st407" + '\\' + "common" + '\\' + "preset" + '\\' +
                "preset_<female|male>_1.cmp), the viewer's Default (Raven, 2026-12-07: 'Use first preset'): skin = the "
                "Skin Tone's two bytes (0x84, 0x85), hair 0x9A, eyeL 0x72, eyeR 0x76 (RGB), lash = Eyelash Length 0x94 (0 Short, "
                "1 Average, 2 Long = the face's mesh group 100 / 101 / 102). INFERRED: the field places "
                "(by their ranges; the layout the save editors publish), and which of the two eye fields is the left.")


def build_colors():
    """The hunter's colours -> armor.json `colors` (COLORS_ABOUT) and docs/ui/skin_BM.png."""
    import tex
    os.makedirs(os.path.join(DOCS, 'ui'), exist_ok=True)
    im, _ = tex.decode(os.path.join(RAW, 'Assets', 'default_tex', 'skin_BM.tex'))
    im.convert('RGB').save(os.path.join(DOCS, 'ui', 'skin_BM.png'), optimize=True)
    refs, uvs = {}, set()
    for key, rel, glb, bones, mats in model_sources():
        if not any(m.get('type') in SKIN_TYPES for m in mats.values()):
            continue
        src, _ = glb_read(glb)
        out, _ = glb_read(os.path.join(DOCS, rel))
        imgs, texs = src.get('images', []), src.get('textures', [])
        for i, mat in enumerate(src.get('materials', [])):
            mm = mats.get(mat.get('name'), {})
            if mm.get('type') not in SKIN_TYPES:
                continue
            cs = {}
            for c in (mm.get('constants') or {}).values():
                cs.update(c)
            uvs.add(tuple(cs.get('fAddColorUV') or ()))
            ref = (mat.get('pbrMetallicRoughness') or {}).get('baseColorTexture')
            name = ((out['materials'][i].get('extras') or {}).get('albedo'))
            assert out['materials'][i].get('name') == mat.get('name'), (key, i)
            if not ref or not name:
                continue
            png = os.path.normpath(os.path.join(os.path.dirname(glb), imgs[texs[ref['index']]['source']]['uri'].replace('/', os.sep)))
            px = [int(v) for v in Image.open(png).convert('RGBA').getpixel((0, 0))[:3]]
            assert refs.setdefault(name, px) == px, (key, name)
    assert uvs == {(0.5, 0.5)}, uvs
    d = open(os.path.join(RAW, 'common', 'face_edit', 'face_edit_palette.pal'), 'rb').read()
    assert d[:4] == b'PAL' + bytes(1) and len(d) == 8 + 4 * 80, len(d)
    presets = ['#%02x%02x%02x' % tuple(d[8 + 4 * i:11 + 4 * i]) for i in range(80)]
    assert all(d[11 + 4 * i] == 255 for i in range(80))
    print('colors: skin map 256 x 256, %d skin albedos %s, %d presets' % (
        len(refs), sorted(set(tuple(v) for v in refs.values())), len(presets)))
    first = {}
    for g, word in (('f', 'female'), ('m', 'male')):
        c = open(os.path.join(RAW, 'stage', 'st407', 'common', 'preset', 'preset_%s_1.cmp' % word), 'rb').read()
        assert len(c) == 170 and c[0x8A] == (1 if g == 'f' else 0), (g, len(c), c[0x8A])
        hx = lambda o: '#%02x%02x%02x' % tuple(c[o:o + 3])
        first[g] = {'skin': [c[0x84], c[0x85]], 'hair': hx(0x9A), 'eyeL': hx(0x72), 'eyeR': hx(0x76), 'lash': c[0x94]}
        assert c[0x94] in (0, 1, 2), c[0x94]
    print('colors: first preset %s' % first)
    return {'skin': {'map': 'ui/skin_BM.png', 'uv': [0.5, 0.5], 'ref': refs}, 'presets': presets, 'first': first}


MAKEUP_ABOUT = (
    "the character creator's Makeup 1 / 2 / 3 as the game draws it (2026-12-08). READ, the PL_EditFace_Mt pixel shader "
    "(ShaderPackage.sdf, CBMhMaterialPLEditFaceLocal): three paint layers A, B, C drawn in that order over the skin tone "
    "and the eyebrows, each from the material's tFacePaintMap (map: its colour channels and its alpha shipped apart, "
    "lossless) on the mesh's SECOND UV set: uv' = (uv2 + offset.zw - 0.5) x (offset.xy + 1) x 2 + 0.5, drawn where 0 <= "
    "uv' < 1; the map is rc = 6 x 6 cells, a number n reads cell (n % 6, n / 6 % 6) and channel n / 36 (0 alpha, 1 red, "
    "2 green, 3 blue); colour = lerp(colour, fPaintColor.rgb x shade, mask x fPaintColor.a), the colour NOT squared; "
    "with bPaintNormal / bPaintShade the cell's red and green are a normal added to the face's and its blue the shade; "
    "roughness and metal are lerped to fPaintRoughness / fPaintMetal the same way; the glow is fPaintColor.rgb x "
    "fPaintEmitIntensity^3 x fPaintEmitIntensityMultiply (100) x sat((mask - 0.1) / 0.9) x fPaintColor.a^3, each layer "
    "lerped over the one below. READ, the exe (work\\exe\\image.bin; the function at 0x141cdd57d that fills the "
    "material from the appearance): num[type] = the paint map number of a Type, the table at 0x143334820 (46 pairs "
    "index, number; read through 0x141679970); bPaintNormal = bPaintShade = 1 <= number <= 22 (normal; 0x141679990); "
    "the appearance holds three 36-byte blocks (colour RGBA bytes / 255, f32 position X, Y = offset.zw, f32 size X, Y = "
    "offset.xy, f32 roughness, f32 metal, f32 glow, i32 Type) and its FIRST block fills layer B, its SECOND layer A, "
    "its THIRD layer C; a Type of 0 draws nothing. READ, common\\face_edit\\face_edit_num.fpn: count byte 10 = 45 "
    "Types (0 = none) and, from byte 46, a float pair a Type = pos, where the creator puts it (205 of the 280 makeups "
    "in the game's presets and NPCs sit exactly there). thumbs = ui\\chara_make\\tex\\thumb_paint00_ID / 01_ID, "
    "the creator's own picture of each Type, cols x rows, Type t at cell (t % cols, t / cols). first = the three Makeups "
    "of the creator's first preset a gender (stage\\st407\\common\\preset\\preset_<female|male>_1.cmp; blocks at "
    "0x06, 0x2A, 0x4E), in MENU order; size = the smallest and largest size any preset or NPC file holds. INFERRED: "
    "Makeup 1 = layer C (the file's third block), Makeup 2 = layer A (its second), Makeup 3 = layer B (its first), from "
    "the creator's own guide lines ('Upper Layer', 'Lower Layer', 'Middle Layer') and the draw order; thumb_paint00 is "
    "the male sheet and 01 the female (by the faces in them); the .cmp is the appearance at an offset of -0x8A (its eye "
    "and eyebrow colours land on the fields the same function reads).")


def build_makeup():
    """The character creator's Makeup -> armor.json `makeup` (MAKEUP_ABOUT) and docs/ui/paint_*."""
    import glob
    import tex
    ui = os.path.join(DOCS, 'ui')
    os.makedirs(ui, exist_ok=True)
    # a Type's paint map number: the exe's own table (the decrypted image, laid out by RVA)
    with open(os.path.join(EXTRACT, 'work', 'exe', 'image.bin'), 'rb') as f:
        f.seek(0x3334820)
        t = struct.unpack('<92I', f.read(368))
    assert [t[2 * i] for i in range(46)] == list(range(46)) and t[1] == 0 and t[91] == 0, t
    fpn = open(os.path.join(RAW, 'common', 'face_edit', 'face_edit_num.fpn'), 'rb').read()
    assert fpn[:4] == b'fpn' + bytes(1) and len(fpn) == 46 + 144 * 8, len(fpn)
    count = fpn[8 + 10]
    assert count == fpn[8 + 15 + 10] == 45, (count, fpn[8 + 15 + 10])
    num = [t[2 * i + 1] for i in range(count)]
    assert num[0] == 0 and len(set(num)) == count and max(num) < 144, num
    fl = struct.unpack_from('<288f', fpn, 46)
    pos = [[round(fl[2 * i], 6), round(fl[2 * i + 1], 6)] for i in range(count)]
    assert pos[0] == [0, 0] and not any(fl[2 * count:]), 'the fpn pairs are not one a Type'
    out = {'rc': [6, 6], 'num': num, 'pos': pos, 'normal': [1, 22], 'map': {}, 'thumbs': {'cols': 5, 'rows': 10}}
    for g, sheet in (('f', 'thumb_paint01_ID'), ('m', 'thumb_paint00_ID')):
        man = json.load(open(os.path.join(CONV, g, 'face', 'face000', 'manifest.json'), encoding='utf-8'))
        mats = man['models']['%s_face000' % g]['materials']
        bound = [m['bound']['tFacePaintMap'] for m in mats.values() if m.get('type') == 'PL_EditFace_Mt' or 'tFacePaintMap' in m.get('bound', {})]
        assert len(bound) == 1, bound
        im, _ = tex.decode(os.path.join(RAW, bound[0].replace('\\', os.sep) + '.tex'))
        a = np.asarray(im.convert('RGBA'))
        assert a.shape[0] == a.shape[1] and a.shape[0] % 6 == 0 or a.shape[0] == 2048, a.shape
        # every Type's cell holds a design in its channel, and nothing else of the map does
        side = a.shape[0] / 6.0
        for ty, n in enumerate(num):
            ch, k = (3, 0, 1, 2)[n // 36], n % 36
            cell = a[int(round(k // 6 * side)):int(round((k // 6 + 1) * side)), int(round(k % 6 * side)):int(round((k % 6 + 1) * side)), ch]
            assert (int(cell.max()) - int(cell.min()) > 100) == (ty > 0), (g, ty, n, int(cell.min()), int(cell.max()))
        Image.fromarray(a[..., :3]).save(os.path.join(ui, 'paint_%s_rgb.png' % g), optimize=True)
        Image.fromarray(a[..., 3]).save(os.path.join(ui, 'paint_%s_a.png' % g), optimize=True)
        out['map'][g] = {'rgb': 'ui/paint_%s_rgb.png' % g, 'a': 'ui/paint_%s_a.png' % g}
        th, _ = tex.decode(os.path.join(RAW, 'ui', 'chara_make', 'tex', sheet + '.tex'))
        assert th.size == (512, 1024), th.size
        th.convert('RGBA').save(os.path.join(ui, 'paint_thumb_%s.webp' % g), 'WEBP', quality=92, method=6)
        out['thumbs'][g] = 'ui/paint_thumb_%s.webp' % g

    def blocks(c):
        """the three makeup blocks of an appearance file, in FILE order"""
        r = []
        for o in (0x06, 0x2A, 0x4E):
            x, y, sx, sy, ro, me, lu = struct.unpack_from('<7f', c, o + 4)
            ty = struct.unpack_from('<i', c, o + 32)[0]
            r.append({'t': ty, 'c': '#%02x%02x%02x' % tuple(c[o:o + 3]), 'a': round(c[o + 3] / 255, 4), 'x': round(x, 5), 'y': round(y, 5),
                      'sx': round(sx, 5), 'sy': round(sy, 5), 'r': round(ro, 4), 'm': round(me, 4), 'l': round(lu, 4)})
        return r
    out['first'] = {}
    for g, word in (('f', 'female'), ('m', 'male')):
        c = open(os.path.join(RAW, 'stage', 'st407', 'common', 'preset', 'preset_%s_1.cmp' % word), 'rb').read()
        assert len(c) == 170
        b = blocks(c)
        assert all(0 <= m['t'] < count for m in b), b
        out['first'][g] = [b[2], b[1], b[0]]            # menu order: Makeup 1 = layer C, Makeup 2 = layer A, Makeup 3 = layer B
    sizes, n = [], 0
    for p in glob.glob(os.path.join(RAW, 'stage', 'st407', 'common', 'preset', '*.cmp')) + glob.glob(os.path.join(RAW, 'npc', '*', 'mod', '*.cmp')):
        c = open(p, 'rb').read()
        if len(c) != 170:
            continue
        for m in blocks(c):
            if m['t']:
                assert 0 < m['t'] < count, (p, m)
                sizes += [m['sx'], m['sy']]
                n += 1
    out['size'] = [min(sizes), max(sizes)]
    print('makeup: %d types, map numbers %s; %d makeups in the presets and NPCs, sizes %s; first %s' % (
        count, num, n, out['size'], {g: [m['t'] for m in v] for g, v in out['first'].items()}))
    return out


# ---- THE WEAPONS (2026-12-08; MHW-Extract CLAUDE.md WEAPONS has the whole reading) ----
# THE TABLES, common\equip\<table>.wp_dat (melee, 66-byte records) / .wp_dat_g (gunner, 69): 10-byte header (u8[4]
# 01 10 09 18, u16, u32 record count). The fields this build uses:
#   +0   u32  the record's index
#   +6   u16  the UNIQUE model number: wp\<cls>\<cls>NNN (0xFFFF: none)
#   +8   u16  the BASE model number: wp\<cls>\bs_<cls>NNN (0xFFFF: none)
#   +10  u16  the PARTS model number: wp\<cls>\parts\op_<cls>NNN, drawn with the base model (0xFFFF: none)
#   +20 (melee) / +24 (gunner)  u8  rarity - 1 (INFERRED from the lines: Buster Sword I 0, II 1, III 2 ...)
#   +56 / +59 u16  the game's order number   +58 / +61 u16  the name's string index in <table>_eng.gmd
# The model fields are READ against the folders (every named record's numbers name folders that exist); the name
# field is READ against the text (Buster Sword I = l_sword record 7). The class names are cm_equip_eng.gmd's WP_*.
# (type number, the exe's folder name is carry.json's, the table)
WP_TABLES = ['l_sword', 'sword', 'w_sword', 'tachi', 'hammer', 'whistle', 'lance', 'g_lance', 's_axe', 'c_axe', 'rod',
             'bow', 'hbg', 'lbg']
WP_LABEL = {'hbg': 'WP_H_BOWGUN', 'lbg': 'WP_L_BOWGUN'}
WCONV = os.path.join(EXTRACT, 'conv', 'weapon')
WTEX = os.path.join(DOCS, 'wtex')
WEAPONS_ABOUT = {
    'source': 'MH World (PC) game files: common\\equip\\*.wp_dat / *.wp_dat_g, common\\text, wp\\ (MHW-Extract\\tools '
              'convert_weapon.py), and the exe\'s per-weapon-type records (tools\\weapon_carry.py)',
    'classes': 'the 14 weapon types in the game\'s own numbering: type, key / list = the hunter\'s motion list with that '
               'type (armor.json poses), name = the game\'s (cm_equip_eng.gmd WP_*), folder / second = the model folder '
               'and the second part\'s file prefix (READ from the exe), carry = the sheathed place of the main and the '
               'second part {joint (a hunter bone id), rot (degrees), pos (cm), scale} (READ from the exe)',
    'weapons': 'per class name, every distinct model ONCE -- a unique model, a base model alone, or a base model '
               'with a parts model (Raven, 2026-12-08: "For weapons, I want only unique modes", "Use final name"; the '
               'base + parts designs were left out at first and put back: "We may have filtered too heavily"): the '
               'model\'s LAST named record by rarity then the game\'s order number (its final upgrade), and the entries '
               'in that same order: id = the record index, name, rar (INFERRED field), model = its key in `models`, '
               'also = the earlier records that draw the same model, as "Name (R#)" (absent = none)',
    'models': 'main / second = the piece keys drawn for the main and the second part (a base model and its parts model '
              'are two pieces in one place; INFERRED that they share one model space), t3 = each part\'s own evwp '
              'adjustment of the carry (added to the class record; absent = zero), mot = the number of its own motion list',
    'pieces': 'every weapon model: glb, triangle count, joints = each skin joint\'s MOD3 bone id (the WEAPON\'s own ids)',
    'forms': 'the weapon\'s OWN two held poses, per motion list of its own (wp\\<cls>\\mot\\wgNN[second]_MM; a model\'s '
             '`form` / `form2` name the main and the second part\'s list): s = the list\'s motion 0, d = its motion 1, each '
             '{bone id (the weapon\'s): {p: local position (m), r: local rotation (x, y, z, w), s: scale}}. INFERRED '
             'from the lists (every list\'s motion 2 runs from pose 0 to pose 1 and motion 3 back, and pose 0 is the bow '
             'folded, the Long Sword pushed home in its scabbard): s is the part put away, d the part in the hand. '
             'Which hunter motion plays which of a list\'s other motions is not read: they are not shipped.',
    'placement': 'READ from the exe (0x14210b8f0): a part whose attach code is on a hand joint (the playing motion\'s '
                 'attach30 / attach47) takes that joint\'s matrix, axes normalised, with no offset; otherwise it is '
                 'sheathed: Joint(axes normalised) . T(pos) . Rz.Ry.Rx(rot) . S(scale) with carry + t3',
}


def read_weapon_table(table):
    gun = table in ('bow', 'hbg', 'lbg')
    d = open(os.path.join(RAW, 'common', 'equip', table + ('.wp_dat_g' if gun else '.wp_dat')), 'rb').read()
    n = struct.unpack_from('<I', d, 6)[0]
    rs = 69 if gun else 66
    assert len(d) == 10 + rs * n, table + ': size'
    _, _, strings = gmd.read(os.path.join(RAW, 'common', 'text', 'steam', table + '_eng.gmd'))
    name_at, rar_at, order_at = (61, 24, 59) if gun else (58, 20, 56)
    out = []
    for i in range(n):
        o = 10 + rs * i
        uniq, base, parts = struct.unpack_from('<3H', d, o + 6)
        si = struct.unpack_from('<H', d, o + name_at)[0]
        name = strings[si] if si < len(strings) else ''
        out.append({'id': i, 'name': text_name(name or ''), 'rar': d[o + rar_at] + 1,
                    'order': struct.unpack_from('<H', d, o + order_at)[0], 'uniq': uniq, 'base': base, 'parts': parts})
    return out


def read_forms(cls, type_no, second):
    """A class's own motion lists -> {list name: {'s': pose of motion 0, 'd': pose of motion 1}} (WEAPONS_ABOUT forms).
    A pose is each track's last key; a list without a motion 0 or 1 gives no pose for it."""
    import glob
    import lmt
    out = {}
    for path in sorted(glob.glob(os.path.join(RAW, 'wp', cls, 'mot', 'wg%02d*' % type_no, '*.lmt'))):
        name = os.path.splitext(os.path.basename(path))[0]
        if name.endswith('_fs') or os.path.getsize(path) <= 16:
            continue
        ms = {m.index: m for m in lmt.read(path)}
        rec = {}
        for key, slot in (('s', 0), ('d', 1)):
            if slot not in ms:
                continue
            pose = {}
            for t in ms[slot].tracks:
                if t.bone > 0xFFFF or not len(t.frames) or t.usage > 2:
                    continue
                v = [float(x) for x in np.asarray(t.values[-1], np.float64)]
                b = pose.setdefault(str(t.bone), {})
                if t.usage == 0:
                    b['r'] = [round(x, 5) for x in v]
                elif t.usage == 1:
                    b['p'] = [round(x * 0.01, 5) for x in v]
                else:
                    b['s'] = [round(x, 4) for x in v]
            rec[key] = pose
        if rec:
            out[name] = rec
    return out


UNIQUE_ONLY = False    # True: only records with a unique-model number (turned off 2026-12-08: it dropped the base +
                       # parts designs, Nergigante's and Kulve Taroth's among them -- Raven: "We may have filtered too heavily")
ONE_PER_MODEL = True   # the Weapon list: one entry a model (a base + parts pair is one model), under its final name


def build_weapons(cap, jobs_n):
    """conv\\weapon -> docs/weapons.json, docs/models/wp, docs/wtex (WEAPONS_ABOUT)."""
    carry = json.load(open(os.path.join(WCONV, 'carry.json')))
    _, cls_names, _ = gmd.read(os.path.join(RAW, 'common', 'text', 'cm_equip_eng.gmd'))
    os.makedirs(WTEX, exist_ok=True)
    manifests = {}

    def manifest(rel):
        if rel not in manifests:
            mp = os.path.join(WCONV, rel.replace('/', os.sep), 'manifest.json')
            manifests[rel] = json.load(open(mp)) if os.path.exists(mp) else None
        return manifests[rel]
    classes, weapons, models, pieces, forms = [], {}, {}, {}, {}
    shared = 0
    staged, jobs, missing = [], [], []

    def piece(cls, rel, stem):
        """One converted model as a piece key (None: not there); repacked once."""
        mf = manifest(rel)
        m = mf and mf['models'].get(stem)
        if not m:
            return None, None
        key = '%s/%s' % (cls, stem)
        if key not in pieces:
            out_rel = 'models/wp/%s/%s.glb' % (cls, stem)
            js, bin_, pending, rec = repack(os.path.join(WCONV, rel.replace('/', os.sep), m['glb']), m['bones'], m['materials'], jobs)
            staged.append((out_rel, js, bin_, pending))
            pieces[key] = {'glb': out_rel, 'tris': rec['tris'], 'joints': rec['joints']}
        return key, m.get('evwp')

    for t, table in enumerate(WP_TABLES):
        c = carry[t]
        assert c['type'] == t
        cls, second = c['folder'], c['second']
        name = cls_names[WP_LABEL.get(table, 'WP_' + table.upper())]
        classes.append({'type': t, 'key': 'w%02d' % t, 'list': 'w%02d_00' % t, 'name': name, 'folder': cls,
                        'second': second, 'carry': c['carry']})
        forms.update(read_forms(cls, t, second))
        rows = []
        for r in read_weapon_table(table):
            if not r['name'] or r['name'] == 'Unavailable' or 'DUMMY' in r['name'].upper():
                continue
            if r['uniq'] != 0xFFFF:
                mkey = '%s%03d' % (cls, r['uniq'])
                srcs = [(cls + '/' + mkey, '%s%03d', r['uniq'])]
            elif UNIQUE_ONLY:
                shared += 1
                continue
            elif r['base'] != 0xFFFF:
                mkey = 'bs_%s%03d' % (cls, r['base'])
                srcs = [(cls + '/' + mkey, 'bs_%s%03d', r['base'])]
                if r['parts'] != 0xFFFF:
                    srcs.append(('%s/parts/op_%s%03d' % (cls, cls, r['parts']), 'op_%s%03d', r['parts']))
                    mkey += '+op%03d' % r['parts']
            else:
                missing.append('%s %d %s: no model number' % (table, r['id'], r['name']))
                continue
            mkey = cls + '/' + mkey
            if mkey not in models:
                rec = {'main': [], 'second': [], 't3': [None, None], 'mot': 0, 'mot2': None}
                for rel, pat, num in srcs:
                    k, ev = piece(cls, rel, pat % (cls, num))
                    if k:
                        rec['main'].append(k)
                        if ev and rec['t3'][0] is None:
                            rec['t3'][0], rec['mot'] = ev['t3'], ev['mot']
                    elif rel.count('/') == 1:
                        missing.append('%s %d %s: no model %s' % (table, r['id'], r['name'], rel))
                    if second:
                        k, ev = piece(cls, rel, pat % (second, num))
                        if k:
                            rec['second'].append(k)
                            if ev and rec['t3'][1] is None:
                                rec['t3'][1] = ev['t3']
                            if ev and rec['mot2'] is None:
                                rec['mot2'] = ev['mot']
                zero = lambda t3: not t3 or (not any(t3['pos']) and not any(t3['rot']) and not t3['scale'])
                rec['t3'] = [None if zero(x) else x for x in rec['t3']]
                if not any(rec['t3']):
                    del rec['t3']
                f1, f2 = 'wg%02d_%02d' % (t, rec['mot']), 'wg%02d%s_%02d' % (t, second or '', rec.pop('mot2') or 0)
                if f1 in forms:
                    rec['form'] = f1
                if second and rec['second'] and f2 in forms:
                    rec['form2'] = f2
                models[mkey] = rec if rec['main'] else None
            if models[mkey]:
                rows.append({'id': r['id'], 'name': r['name'], 'rar': r['rar'], 'order': r['order'], 'model': mkey})
        rows.sort(key=lambda x: (x['rar'], x['order'], x['id']))
        for x in rows:
            del x['order']
        named = len(rows)
        if ONE_PER_MODEL:                    # one entry a model: its LAST record, the earlier ones named in `also`
            last = {}
            for x in reversed(rows):
                if x['model'] in last:
                    last[x['model']].setdefault('also', []).insert(0, '%s (R%d)' % (x['name'], x['rar']))
                else:
                    last[x['model']] = x
            rows = list(last.values())[::-1]
        weapons[name] = rows
        print('  %-15s %3d entries (%3d named weapons on a model of their own; %3d on a shared base left out)' % (
            name, len(rows), named, shared))
        shared = 0
    models = {k: v for k, v in models.items() if v}
    uniq = sorted(set(jobs))
    print('weapons: %d pieces, %d textures (max side %d)' % (len(pieces), len(uniq), cap))
    with ProcessPoolExecutor(jobs_n) as ex:
        res = dict(zip(uniq, ex.map(webp, [(p, k, cap, 'wtex') for p, k in uniq], chunksize=8)))
    for rel, js, bin_, pending in staged:
        for ex_, slot, job in pending:
            ex_[slot] = res[job][0]
        os.makedirs(os.path.dirname(os.path.join(DOCS, rel)), exist_ok=True)
        glb_write(os.path.join(DOCS, rel), js, bin_)
    used = set(v[0] for v in res.values())
    for f in os.listdir(WTEX):
        if 'wtex/' + f not in used:
            os.remove(os.path.join(WTEX, f))
    keep = set(os.path.normpath(os.path.join(DOCS, v['glb'])) for v in pieces.values())
    wm = os.path.join(DOCS, 'models', 'wp')
    for dp, _, fs in os.walk(wm):
        for f in fs:
            if os.path.normpath(os.path.join(dp, f)) not in keep:
                os.remove(os.path.join(dp, f))
    data = {'version': 1, 'generated': datetime.datetime.now().isoformat(timespec='seconds'), '_about': WEAPONS_ABOUT,
            'classes': classes, 'weapons': weapons, 'models': models, 'pieces': pieces, 'forms': forms}
    with open(os.path.join(DOCS, 'weapons.json'), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    tsize = sum(os.path.getsize(os.path.join(WTEX, f)) for f in os.listdir(WTEX))
    msize = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(wm) for f in fs)
    print('forms: %d lists; %d models with a form, %d with a second part\'s' % (
        len(forms), sum(1 for v in models.values() if 'form' in v), sum(1 for v in models.values() if 'form2' in v)))
    print('weapons.json: %d weapons, %d models, %d pieces; wtex %d files %.1f MB; models/wp %.1f MB' % (
        sum(len(v) for v in weapons.values()), len(models), len(pieces), len(os.listdir(WTEX)), tsize / 1e6, msize / 1e6))
    for m in missing[:40]:
        print('  ' + m)
    if len(missing) > 40:
        print('  ... %d more' % (len(missing) - 40))


def model_sources():
    """(piece key, docs-relative glb, conv glb, manifest bones, manifest materials) for every converted model."""
    out = []
    for g in GENDERS:
        gd = os.path.join(CONV, g)
        for s in sorted(os.listdir(gd)) if os.path.isdir(gd) else []:
            if s == 'face':
                for f in sorted(os.listdir(os.path.join(gd, 'face'))):
                    mf = json.load(open(os.path.join(gd, 'face', f, 'manifest.json')))
                    for part, m in mf['models'].items():
                        key = '%s_%s' % (g, part[2:] if part.startswith(g + '_') else part)
                        out.append((key, 'models/%s/%s.glb' % (g, key), os.path.join(gd, 'face', f, m['glb']), m['bones'], m['materials']))
                continue
            mp = os.path.join(gd, s, 'manifest.json')
            if not os.path.exists(mp):
                continue
            mf = json.load(open(mp))
            for part, m in mf['models'].items():
                key = '%s_%s_%s' % (g, s, part)
                out.append((key, 'models/%s/%s.glb' % (g, key), os.path.join(gd, s, m['glb']), m['bones'], m['materials']))
    hd = os.path.join(CONV, 'hair')
    for h in sorted(os.listdir(hd)) if os.path.isdir(hd) else []:
        mf = json.load(open(os.path.join(hd, h, 'manifest.json')))
        for part, m in mf['models'].items():
            out.append((part, 'models/hair/%s.glb' % part, os.path.join(hd, h, m['glb']), m['bones'], m['materials']))
    return out


def build_face_edit():
    """The character creator's face shapes (..\\tools\\convert_face_edit.py) into docs/face_edit.json, as converted."""
    import shutil
    a = os.path.join(EXTRACT, 'conv', 'player', 'face_edit.json')
    if not os.path.exists(a):
        print('face shapes: no conv/player/face_edit.json (run tools/convert_face_edit.py); the viewer shows the face as modelled')
        return
    shutil.copyfile(a, os.path.join(DOCS, 'face_edit.json'))
    d = json.load(open(a, encoding='utf-8'))
    print('face shapes: ' + '; '.join('%s %s' % (g, ', '.join('%s %d' % (q['key'], len(q['types'])) for q in d[g]['parts'])) for g in GENDERS))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--max', type=int, default=1024, help='largest texture side shipped (default 1024)')
    ap.add_argument('--jobs', type=int, default=max(1, (os.cpu_count() or 2) - 2))
    ap.add_argument('--poses-only', action='store_true', help='only docs/poses and armor.json poses; the rest is kept')
    ap.add_argument('--face-only', action='store_true', help='only docs/face_edit.json; the rest is kept')
    ap.add_argument('--helms-only', action='store_true', help='only docs/helms and armor.json helms; the rest is kept')
    ap.add_argument('--colors-only', action='store_true', help='only docs/ui/skin_BM.png and armor.json colors; the rest is kept')
    ap.add_argument('--makeup-only', action='store_true', help='only docs/ui/paint_* and armor.json makeup; the rest is kept')
    ap.add_argument('--weapons-only', action='store_true', help='only docs/weapons.json, docs/models/wp, docs/wtex; the rest is kept')
    a = ap.parse_args()
    if a.weapons_only:
        build_weapons(a.max, a.jobs)
        return
    if a.helms_only:
        aj = os.path.join(DOCS, 'armor.json')
        data = json.load(open(aj, encoding='utf-8'))
        data['helms'] = build_helms(data['pieces'])
        data['_about']['helms'] = HELMS_ABOUT
        with open(aj, 'w', encoding='utf-8', newline='\n') as f:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        return
    if a.colors_only:
        aj = os.path.join(DOCS, 'armor.json')
        data = json.load(open(aj, encoding='utf-8'))
        data['colors'] = build_colors()
        data['_about']['colors'] = COLORS_ABOUT
        with open(aj, 'w', encoding='utf-8', newline='\n') as f:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        return
    if a.makeup_only:
        aj = os.path.join(DOCS, 'armor.json')
        data = json.load(open(aj, encoding='utf-8'))
        data['makeup'] = build_makeup()
        data['_about']['makeup'] = MAKEUP_ABOUT
        with open(aj, 'w', encoding='utf-8', newline='\n') as f:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        return
    if a.face_only:
        build_face_edit()
        return
    if a.poses_only:
        aj = os.path.join(DOCS, 'armor.json')
        data = json.load(open(aj, encoding='utf-8'))
        data['poses'] = build_poses()
        data['_about']['poses'] = POSES_ABOUT
        with open(aj, 'w', encoding='utf-8', newline='\n') as f:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        return
    os.makedirs(TEX, exist_ok=True)
    src = model_sources()
    print('models: %d' % len(src))
    pieces, staged, jobs = {}, [], []
    head_w, chest_w = {}, {}
    edit_face = set()
    for key, rel, glb, bones, mats in src:
        js, bin_, pending, rec = repack(glb, bones, mats, jobs)
        staged.append((rel, js, bin_, pending))
        pieces[key] = {'glb': rel, 'tris': rec['tris'], 'joints': rec['joints']}
        if rec['dye']:
            pieces[key]['dye'] = rec['dye']
        if is_edit_face(js):
            edit_face.add(key)
        # THE AIM JOINTS (game.js aimJoints), measured: the joint the faces' weight sits on, and the one the innerwear
        # bodies' does
        if re.match(r'^[fm]_face\d+$', key) or re.match(r'^[fm]_pl50[01]_0000_body$', key):
            tw = joint_weights(js, bin_)
            dst = head_w if 'face' in key else chest_w
            for j, w in tw.items():
                gid = rec['joints'][j]['gid']
                dst[gid] = dst.get(gid, 0.0) + w
    uniq = sorted(set(jobs))
    print('textures: %d unique, max side %d' % (len(uniq), a.max))
    with ProcessPoolExecutor(a.jobs) as ex:
        res = dict(zip(uniq, ex.map(webp, [(p, k, a.max) for p, k in uniq], chunksize=8)))
    for rel, js, bin_, pending in staged:
        for ex_, slot, job in pending:
            ex_[slot] = res[job][0]
        os.makedirs(os.path.dirname(os.path.join(DOCS, rel)), exist_ok=True)
        glb_write(os.path.join(DOCS, rel), js, bin_)
    used = set(v[0] for v in res.values())
    stale = [f for f in os.listdir(TEX) if 'tex/' + f not in used]
    for f in stale:
        os.remove(os.path.join(TEX, f))
    if stale:
        print('removed %d unused textures' % len(stale))

    # ---- the armour lists ----
    table = read_table()
    scol = read_scolor()
    armor = {s: [] for s in SLOTS}
    skipped = 0
    for r in table:
        if not r['name'] or 'DUMMY' in (r['label'] or '') or 'DUMMY' in r['name']:
            skipped += 1
            continue
        e = {'id': r['id'] + 1, 'name': r['name'], 'rar': r['rar'], 'kind': r['kind'], 'model': r['model']}
        sc = scol[SLOTS.index(r['slot'])].get(r['did'])
        if sc:
            e['sc'] = sc
        e['dye'] = dye_region(r['var'], sc)
        for g in GENDERS:
            k = '%s_%s_%s' % (g, r['model'], r['slot'])
            if k in pieces:
                e[g] = k
        if any(g in e for g in GENDERS):
            armor[r['slot']].append(e)
        else:
            skipped += 1
    faces = {g: sorted(k for k in pieces if re.match(r'^%s_face\d+$' % g, k)) for g in GENDERS}
    # THE HUNTER'S OWN FACE draws with the edit-face shader (PL_EditFace_Mt: face000, and the male face001); every other
    # face folder is a COMPLETE CHARACTER HEAD with its own skin, and often its own hair or a set's textures
    # (f_face002 binds f_body070's, m_face003 m_body069's, f_face004 f_body131's): heads[i] says which. The hunter's
    # face first, so index 0 is it. Which set wears which head is not read.
    faces = {g: sorted(faces[g], key=lambda k: (k not in edit_face, k)) for g in GENDERS}
    heads = {g: [k not in edit_face for k in faces[g]] for g in GENDERS}
    eyes = {g: [k + '_eyelens' if k + '_eyelens' in pieces else None for k in faces[g]] for g in GENDERS}
    hair = sorted(k for k in pieces if re.match(r'^hair\d+$', k))
    inner = {g: {s: ['%s_%s_%s' % (g, m, s) if '%s_%s_%s' % (g, m, s) in pieces else None for m in INNER]
                 for s in SLOTS if s != 'helm'} for g in GENDERS}
    aim = {'head': max(head_w, key=head_w.get) if head_w else None, 'chest': max(chest_w, key=chest_w.get) if chest_w else None}
    data = {
        'version': 1,
        'generated': datetime.datetime.now().isoformat(timespec='seconds'),
        '_about': {
            'source': 'MH World (PC) game files, extracted and converted by MHW-Extract\\tools (own Oodle Kraken decoder, '
                      'PKG / MOD3 / MRL3 / TEX / GMD readers; convert_armor.py)',
            'armor': 'per slot, every record of common\\equip\\armor.am_dat that names a model: id = record index, name = '
                     'its armor_eng.gmd name (icons as Greek letters), rar = rarity (INFERRED: record +20 plus 1), kind = '
                     '0 armor / 2 layered / 1, 3 collaboration (INFERRED), model = the pl folder, f / m = the piece key '
                     'drawn for that gender (absent: no model for that gender). The field layout is in '
                     'scripts/build_viewer.py; every field is INFERRED from the data, not read from the exe.',
            'pieces': 'every model: glb, triangle count, joints = each skin joint\'s MOD3 bone id',
            'chars': 'faces (pl\\<g>_face\\faceNNN), each face\'s eye lenses, hairstyles (pl\\hair, shared by both genders); '
                     'heads[i] = face i is a complete character head (no PL_EditFace_Mt material), not the hunter\'s face',
            'inner': 'the clothing an empty slot shows: the innerwear sets pl500 / pl501 (which one the game draws is not read)',
            'aim': 'measured: the bone id carrying the most face weight (head) and innerwear body weight (chest)',
            'textures': 'largest side %d (game files up to 4096)' % a.max,
            'poses': POSES_ABOUT,
            'helms': HELMS_ABOUT,
            'colors': COLORS_ABOUT,
            'dye': DYE_ABOUT,
            'makeup': MAKEUP_ABOUT,
        },
        'genders': GENDERS,
        'slots': SLOTS,
        'armor': armor,
        'pieces': pieces,
        'chars': {g: {'face': faces[g], 'heads': heads[g], 'eyes': eyes[g], 'hair': hair} for g in GENDERS},
        'inner': inner,
        'aim': aim,
        'poses': build_poses(),
        'helms': build_helms(pieces),
        'colors': build_colors(),
        'makeup': build_makeup(),
    }
    with open(os.path.join(DOCS, 'armor.json'), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    size = sum(os.path.getsize(os.path.join(TEX, f)) for f in os.listdir(TEX))
    msize = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(os.path.join(DOCS, 'models')) for f in fs)
    print('armor.json: %s records (%d skipped), %d pieces, faces f %d m %d, hair %d, aim %s' % (
        {s: len(v) for s, v in armor.items()}, skipped, len(pieces), len(faces['f']), len(faces['m']), len(hair), aim))
    print('tex/ %d files %.1f MB; models %.1f MB' % (len(os.listdir(TEX)), size / 1e6, msize / 1e6))
    build_face_edit()
    if os.path.exists(os.path.join(WCONV, 'carry.json')):
        build_weapons(a.max, a.jobs)


if __name__ == '__main__':
    main()
