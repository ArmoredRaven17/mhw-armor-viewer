# MHW Armor Viewer

A fan-made 3D viewer for the armor of Monster Hunter: World, with the game's own models, textures and names. A basic
first version (2026-12-05): every armor piece for both genders, the faces, eye lenses and hairstyles, and the hunter's
own motions (2026-12-06). The Hunter panel's Face, Brow Type, Eyes, Nose and Mouth lists are the character creator's
own types (2026-12-06): the creator has one editable face a gender and each list moves a set of its bones
(`docs/face_edit.json`, from the game's `common\face_edit`). Eyebrows, facial hair, makeup and the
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

Not in this version (not read from the game yet, so not offered): the Rainbow pigment,
weapons and their motions, the Guild Card.

## Build

The textures and models (`docs/tex`, `docs/models`, 4.3 GB) are not in this repository: the build below writes them.

The data comes from `MHW-Extract` (the parent folder: its `CLAUDE.md` has the formats and what is READ or INFERRED).

```
python ..\tools\pkg.py extract "pl/?_equip/*/mod/*.mod3" "pl/?_equip/*/mod/*.mrl3" "pl/?_equip/*/mod/*.tex" "pl/common_tex/*" "pl/?_face/*/mod/*" "pl/hair/*/mod/*"
python ..\tools\convert_armor.py          # raw\pl -> conv\armor (glb + png per model)
python ..\tools\pkg.py extract "hm/common/*"
python ..\tools\convert_player_anim.py    # raw\hm\common\mot -> conv\player (rigs, one glb per motion list)
python ..\tools\pkg.py extract "common/face_edit/*" "stage/st407/common/preset/*" "pl/*.evhl" "Assets/default_tex/skin_BM.tex"
python ..\tools\convert_face_edit.py      # the character creator's face shapes -> conv\player\face_edit.json
python scripts\build_viewer.py            # conv\armor, conv\player -> docs\ (glb, WebP textures, armor.json, face_edit.json)
python scripts\check_data.py              # offline check of docs\
python dev\serve.py 5670                  # http://localhost:5670/
```

`docs/base/` is the shared viewer base, pulled from the GU Armor Viewer (`python dev/sync-base.py --check`); a fix to
it is made upstream, never here.

## AI Use

Anthropic's Claude Code was used for decoding the game files, extracting assets, code generation and code assistance.
However, this app was manually reviewed, tested, validated and revised by me.
