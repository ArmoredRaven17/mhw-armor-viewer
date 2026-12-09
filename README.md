# MHW Armor Viewer

**https://armoredraven17.github.io/mhw-armor-viewer/**

A fan-made 3D viewer for the armor of Monster Hunter: World, with the game's own models, textures and names. A basic
first version (2026-12-05): every armor piece for both genders, the faces, eye lenses and hairstyles, and the hunter's
own motions (2026-12-06). The Hunter panel's Face, Brow Type, Eyes, Nose and Mouth lists are the character creator's
own types (2026-12-06): the creator has one editable face a gender and each list moves a set of its bones
(`docs/face_edit.json`, from the game's `common\face_edit`). Makeup 1, 2 and 3 are the creator's own (2026-12-08):
its 44 designs -- makeup, scars, tattoos, war paint -- drawn the way the game's face shader draws its three paint
layers, each with the creator's Type, Color, Position, Size, Transparency, Texture and Luminescent rows; the Type
pictures are the creator's own thumbnails, a picked Type goes where the creator puts it, and Default is the first
preset's makeup (`armor.json` `makeup`; `build_viewer.py --makeup-only`). Which Makeup is which of the shader's
layers follows the creator's "Upper / Middle / Lower Layer" lines (not read from the menu's code); a Makeup's
Metallic texture is not drawn. Eyebrows, facial hair and the
position sliders are not read; Eyelash Length is the creator's own row (2026-12-07). Skin Tone, Hair Color and the two Eye Colors are the creator's own rows (2026-12-06),
applied the way the game's pixel shaders apply them: the skin tone is a place on the game's skin tone map
(`docs/ui/skin_BM.png`), swapped in for the reference tone each skin texture is painted on; the hair color multiplies
the hair texture; an eye color fills the iris. The selector's swatches are the creator's 80 Color Presets
(`armor.json` `colors`; `build_viewer.py --colors-only`). Default on each row is the creator's first preset for the
hunter's gender (2026-12-07). Eyebrow, Facial Hair and Clothing Color are not drawn yet. What a helm does to the hair and the face is the game's own
(2026-12-06): each helm's `.evhl` says whether the hairstyle is drawn, where it puts each hairstyle's bones to tuck it
under the helm, and how far it shrinks the face inside a closed helm (`armor.json` `helms`, `docs/helms/`;
`build_viewer.py --helms-only`).
Not affiliated with, endorsed by, or supported by Capcom.

Which meshes of a model are drawn is the model's own flag (2026-12-07: MOD3 mesh flag bit 0; a hairstyle's scalp
layers are blended over the skin).

Armor Pigment (2026-12-07): a piece's dye-able regions are its own color mask's (region A = the mask's red, B = its
green), colored the way the game's armor shader colors them, starting from the game's own colors for that piece
(`common\pl\equip_scolor.evsc`). Which of the two regions a pigment changes is worked out from that data (an alpha
piece's A, a beta piece's B), not read from the game's code. The Dye mask tick shows where each worn piece's pigment lands in magenta and greys out everything else.

Weapons (2026-12-08): the game's own models for all 14 weapon types, listed by rarity under the game's names
(`common\equip\*.wp_dat`). Only the unique designs are listed, once each: a weapon the game draws from a shared base
model (with or without monster parts added) is left out, and a model several named weapons share is one entry under
its final (highest rarity) name, with the earlier ones in its tooltip. Where a weapon sits is the game's own rule, with no per-weapon adjustment in this app:
a hunter motion carries a code on each hand that says which part of the weapon that hand holds, and a part no hand
holds is sheathed on the joint and at the offset of its type's carry record plus its model's own adjustment (`.evwp`).
Carry: Drawn plays a Stance (a motion of that weapon type's own list); Sheathed, or picking a Pose, puts it away.
A weapon that folds shows its put-away shape sheathed and its open shape drawn: those two shapes are the first two
motions of the weapon's own motion list, and which is which is worked out from the lists, not read from the game's code.

Not in this version (not read from the game yet, so not offered): the Rainbow pigment, a weapon's own draw, sheathe
and attack movements, Kinsects, the Guild Card.

## Build

The textures and models (`docs/tex`, `docs/models`, `docs/wtex`, 4.9 GB) are not in this repository: the build below writes them,
and `python scripts\publish_split.py push` publishes them on GitHub Pages sites of their own
(`mhw-armor-viewer-assets-1` .. `-7`; a Pages site may hold 1 GB), which the published page loads them from
(`docs/asset-sites.json`). This repo's own site is `docs/` as tracked, deployed by `.github/workflows/deploy-pages.yml`.

The data comes from `MHW-Extract` (the parent folder: its `CLAUDE.md` has the formats and what is READ or INFERRED).

```
python ..\tools\pkg.py extract "pl/?_equip/*/mod/*.mod3" "pl/?_equip/*/mod/*.mrl3" "pl/?_equip/*/mod/*.tex" "pl/common_tex/*" "pl/?_face/*/mod/*" "pl/hair/*/mod/*"
python ..\tools\convert_armor.py          # raw\pl -> conv\armor (glb + png per model)
python ..\tools\pkg.py extract "hm/common/*" "hm/wp/*/mot/*"
python ..\tools\convert_player_anim.py    # raw\hm -> conv\player (rigs, one glb per motion list)
python ..\tools\pkg.py extract "wp/*" "common/equip/*" "common/text/steam/*_eng.gmd" "common/text/cm_equip_eng.gmd"
python ..\tools\convert_weapon.py         # raw\wp -> conv\weapon (glb + png per model, each model's .evwp)
python ..\tools\weapon_carry.py           # the weapon types' carry records -> conv\weapon\carry.json
python ..\tools\pkg.py extract "common/face_edit/*" "stage/st407/common/preset/*" "pl/*.evhl" "Assets/default_tex/skin_BM.tex"
python ..\tools\convert_face_edit.py      # the character creator's face shapes -> conv\player\face_edit.json
python scripts\build_viewer.py            # conv\armor, conv\player, conv\weapon -> docs\ (glb, WebP textures, armor.json, face_edit.json, weapons.json)
python scripts\check_data.py              # offline check of docs\
python dev\serve.py 5670                  # http://localhost:5670/
```

`docs/base/` is the shared viewer base, pulled from the GU Armor Viewer (`python dev/sync-base.py --check`); a fix to
it is made upstream, never here.

## AI Use

Anthropic's Claude Code was used for decoding the game files, extracting assets, code generation and code assistance.
However, this app was manually reviewed, tested, validated and revised by me.
