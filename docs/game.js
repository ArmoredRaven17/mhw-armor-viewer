// THIS VIEWER'S GAME, for the shared viewer base (docs/base; the plan: C:\\Coding Repos\\VIEWER-BASE-PLAN.md). Every value
// the base needs that differs between viewers lives here or in docs/adapter.js, never in a base file. A CLASSIC script,
// loaded before docs/base/ui/shell.js, so the theme and the saved view preferences apply before the first paint; the
// page's modules read the same object (window.VIEWER_GAME). Forked from the MHFU Armor Viewer's game.js (2026-12-05).
//
// A BASIC FIRST VERSION (Raven, 2026-12-05: "let's make an basic Armor viewer"): the armour, faces and hairstyles in bind
// pose. Weapons came in on 2026-12-08 (docs/app.js, weapons.json). MHW's Guild Card is NOT read: its rows are empty or
// hidden (docs/app.js), never stand-ins. What is read is in MHW-Extract\CLAUDE.md.
window.VIEWER_GAME = {
  id: 'mhw',
  // every localStorage key the base writes is this prefix + '-' + a name (mhw-: this app can share an origin with the
  // other Armor Viewers and keeps its own)
  storagePrefix: 'mhw-armor-viewer',
  panelsUntilReady: true,
  // THE THEMES: the MH apps family's palette, the hexes unchanged, named for MH World monsters -- the MHW Monster
  // Viewer's list (MHW-Monster-Viewer\docs\index.html), with its icons. The family default #1E2025 is Fatalis in the MH
  // World apps (Raven, 2026-12-05: "Forbidden in MH:W apps will be Fatalis").
  themes: [
    { name: "Teostra", hex: "#570B0B", icon: "em027" },
    { name: "Rathalos", hex: "#b51717", icon: "em002" },
    { name: "Glavenus", hex: "#783E0F", icon: "em080" },
    { name: "V. Tobi-Kadachi", hex: "#C7620E", icon: "em109_01" },
    { name: "Tigrex", hex: "#74631D", icon: "em032" },
    { name: "Rajang", hex: "#9C8328", icon: "em023" },
    { name: "Pukei-Pukei", hex: "#436713", icon: "em102" },
    { name: "Shara Ishvalda", hex: "#67922E", icon: "em126" },
    { name: "Deviljho", hex: "#0B570F", icon: "em043" },
    { name: "Rathian", hex: "#39993E", icon: "em001" },
    { name: "Radobaan", hex: "#14503d", icon: "em114" },
    { name: "Zinogre", hex: "#279773", icon: "em057" },
    { name: "Tobi-Kadachi", hex: "#0C5D68", icon: "em109" },
    { name: "Kirin", hex: "#118898", icon: "em011" },
    { name: "Dodogama", hex: "#005984", icon: "em116" },
    { name: "Legiana", hex: "#0080c1", icon: "em111" },
    { name: "Brachydios", hex: "#0B2757", icon: "em063" },
    { name: "A. Rathalos", hex: "#0b3f97", icon: "em002_01" },
    { name: "Nargacuga", hex: "#1F0B57", icon: "em037" },
    { name: "E. Odogaron", hex: "#4e2fa2", icon: "em113_01" },
    { name: "Yian Garuga", hex: "#62008f", icon: "em018" },
    { name: "F. Anjanath", hex: "#8e50ab", icon: "em100_01" },
    { name: "Odogaron", hex: "#D4358C", icon: "em113" },
    { name: "Namielle", hex: "#C8679D", icon: "em125" },
    { name: "Leshen", hex: "#5a411f", icon: "em127" },
    { name: "Diablos", hex: "#997c54", icon: "em007" },
    { name: "Barroth", hex: "#835A32", icon: "em044" },
    { name: "Kulu-Ya-Ku", hex: "#B17A47", icon: "em107" },
    { name: "K. Daora", hex: "#505358", icon: "em024" },
    { name: "S. Rathalos", hex: "#7C879B", icon: "em002_02" },
    { name: "Fatalis", hex: "#1E2025", icon: "em013" },
  ],
  themeDefault: '#1E2025',             // Fatalis
  // assets/MonsterIcons/MHW-<em id>_Icon.webp, the MHW Monster Viewer's icons
  themeIcon: function (name) { return 'assets/MonsterIcons/MHW-' + name + '_Icon.webp'; },
  themeIconFallback: 'assets/MonsterIcons/MHW-question_Icon.webp',
  paneTabs: [],
  // the joints the camera's aim takes, by MOD3 bone id, MEASURED by scripts/build_viewer.py (armor.json `aim`): the
  // bone carrying the most of the faces' skin weight (head) and of the innerwear bodies' (chest). Not a game field.
  aimJoints: { head: 4, chest: 2 },
  aimHeadLift: 0.06,                   // the viewer's own lift, not measured
  aimRefreshSkinBounds: true,
  setFileName: 'mhw-armor-set.json',
  setFileLabel: 'MHW armor set',
  // THE HUNTER'S COLOUR ROWS (base/ui/colour-rows.js): the character creator's Skin Tone, Hair Color and two Eye Colors,
  // in its words (READ: cm_chara_make_eng.gmd CHARA_MAKE_LIST_SKIN / _HAIR / _EYE2 / _EYE3). No named colours: the
  // game names none (its Color Presets are the selector's swatches, docs/adapter.js pigmentSections). Every row's
  // Default is a colour of its own: the character creator's first preset for the hunter's gender (Raven, 2026-12-07:
  // "Use first preset"; docs/app.js defaultColourOf). Eyebrow Color, Facial Hair Color and Clothing Color wait for
  // what they colour.
  colourNames: [],
  colourParts: [['skinColor', 'skin', { names: [] }], ['hairColor', 'hair', { names: [] }],
                ['eyeColorR', 'eyeR', { names: [] }], ['eyeColorL', 'eyeL', { names: [] }],
                // each Makeup's Color (docs/app.js THE MAKEUP TABS): Default = the first preset's for that Makeup
                ['mk1Color', 'mk1', { names: [] }], ['mk2Color', 'mk2', { names: [] }], ['mk3Color', 'mk3', { names: [] }]],
  colourPartsPalico: [],
  colourRows: { skin: { default: true }, hair: { default: true }, eyeR: { default: true }, eyeL: { default: true },
                mk1: { default: true }, mk2: { default: true }, mk3: { default: true } },
  // no bare clothing choice: an empty chest, arms, waist or legs slot draws the innerwear (docs/app.js modelFor)
  clothingNone: false,
  colourChannel: null,
  weaponRows: [],
  // THE HUNTER PANEL'S ROWS, in GU's order where MHW has the row. Face, Hairstyle, Eyes, Nose, Mouth and Brow Type are
  // the character creator's own words (READ: common\text\cm_chara_make_eng.gmd CHARA_MAKE_LEFT_MENU_00 / 02 / 04 /
  // 05 / 06, CHARA_MAKE_EDIT_FOREHEAD_TYPE) and stand in its menu order; each lists the creator's types for that part
  // of the one editable face (docs/face_edit.json)
  hunterRows: [
    { kind: 'select', input: 'genderSel', label: 'Gender', options: [['f', 'Female'], ['m', 'Male']] },
    { kind: 'select', input: 'clothing', label: 'Innerwear', title: 'What an empty chest, arms, waist or legs slot shows' },
    { kind: 'select', input: 'faceStyle', label: 'Face', title: "The character creator's Face types: the outline of the face" },
    { kind: 'colour', input: 'skinColor', label: 'Skin Tone',
      title: "The character creator's Skin Tone: a place on the game's skin tone map, shown under this row" },
    { kind: 'select', input: 'hairStyle', label: 'Hairstyle' },
    { kind: 'colour', input: 'hairColor', label: 'Hair Color', title: "The character creator's Hair Color" },
    { kind: 'select', input: 'browType', label: 'Brow Type', title: "The character creator's Brow Type (Eyebrows): the shape of the brow" },
    { kind: 'select', input: 'eyesType', label: 'Eyes', title: "The character creator's Eyes types" },
    { kind: 'colour', input: 'eyeColorR', label: 'Eye Color (Right)', title: "The character creator's Eye Color (Right)" },
    { kind: 'colour', input: 'eyeColorL', label: 'Eye Color (Left)', title: "The character creator's Eye Color (Left)" },
    // the creator's own words (READ: CHARA_MAKE_EDIT_EYELASH_TYPE, CHARA_MAKE_EYELASH_TYPE1-3)
    { kind: 'select', input: 'lashLen', label: 'Eyelash Length', options: [['0', 'Short'], ['1', 'Average'], ['2', 'Long']],
      title: "The character creator's Eyelash Length" },
    { kind: 'select', input: 'noseType', label: 'Nose', title: "The character creator's Nose types" },
    { kind: 'select', input: 'mouthType', label: 'Mouth', title: "The character creator's Mouth types" },
    // each Makeup's Color (READ: CHARA_MAKE_LIST_COLOR); app.js moves the row under its Makeup's Type
    { kind: 'colour', input: 'mk1Color', label: 'Color', title: "Makeup 1's Color. The game hands the color to the face's shader as it is, so it draws lighter than its swatch" },
    { kind: 'colour', input: 'mk2Color', label: 'Color', title: "Makeup 2's Color. The game hands the color to the face's shader as it is, so it draws lighter than its swatch" },
    { kind: 'colour', input: 'mk3Color', label: 'Color', title: "Makeup 3's Color. The game hands the color to the face's shader as it is, so it draws lighter than its swatch" },
    { kind: 'select', input: 'pose', label: 'Pose', options: [['', 'Bind Pose']],
      title: "The hunter's own motions, by motion list and the game's motion number" },
  ],
  // THE HUNTER PANEL'S TABS (Raven, 2026-12-08: "Looking over the MH Rise Armor Viewer, update the Hunter Panel"; docs/
  // app.js buildHunterTabs; this app's own, the base knows nothing of it). The tabs are THE CHARACTER CREATOR'S OWN MENU,
  // in its order and words (READ: cm_chara_make_eng.gmd CHARA_MAKE_LEFT_MENU_00 - _09, "Face" to "Makeup 2", _15
  // "Makeup 3" and _12 "Clothing"; that Makeup 3 sits after Makeup 2 is INFERRED from its name -- Iceborne added it with
  // the next free key). A row is a hunterRows input's id, or the id of a block app.js builds (skinBoard: the skin tone
  // map). Gender and Pose are not the creator's menu: no tab names them, so they stay above the tabs. A tab with nothing
  // to show is not shown: Facial Hair waits for what it draws; the creator's Expression, Voice and Default Armor have no
  // place here. `makeup`: the tab is that Makeup (0, 1, 2 = Makeup 1, 2, 3), built by docs/app.js buildMakeup around its
  // Color row; its tooltip is the creator's guide line (READ: CHARA_MAKE_GUIDE_08 / _09 / _15).
  hunterTabs: [
    { label: 'Face', rows: ['faceStyle'], title: 'Change the outline of your face.' },
    { label: 'Skin', rows: ['skinColor', 'skinBoard'], title: 'Change your skin color.' },
    { label: 'Hairstyle', rows: ['hairStyle', 'hairColor'], title: 'Change your hairstyle and hair color.' },
    { label: 'Eyebrows', rows: ['browType'], title: 'Change your brow, your eyebrows and eyebrow color.' },
    { label: 'Eyes', rows: ['eyesType', 'eyeColorR', 'eyeColorL', 'lashLen'], title: 'Change your eyes, their position, and their color.' },
    { label: 'Nose', rows: ['noseType'], title: 'Change your nose and its position.' },
    { label: 'Mouth', rows: ['mouthType'], title: 'Change your mouth and its position.' },
    { label: 'Facial Hair', rows: [], title: 'Change your facial hair and its color.' },
    { label: 'Makeup 1', rows: ['mk1Color'], makeup: 0, title: 'Upper Layer: Apply makeup or face paint to your mouth, eyes, and face.' },
    { label: 'Makeup 2', rows: ['mk2Color'], makeup: 1, title: 'Lower Layer: Apply makeup or face paint to your mouth, eyes, and face.' },
    { label: 'Makeup 3', rows: ['mk3Color'], makeup: 2, title: 'Middle Layer: Apply makeup or face paint to your mouth, eyes, and face.' },
    { label: 'Clothing', rows: ['clothing'], title: 'Change your clothing and its color.' },
  ],
  hunterNewTitle: "A new hunter: no armor, the first face and hairstyle, the creator's first preset colors",
  // GUILD INFO: MHW's Guild Card is not read -- no Hunter Rank bands, so no name plate (the base's rule) and no titles
  guildInfo: { hrBands: null, titles: null, icons: null, iconCells: {}, font: "'Segoe UI', system-ui, sans-serif" },
  // the Armor Pigment screen's own words (READ: cm_chara_make_eng.gmd ARMOR_COLOR_PARTS_HEAD / BODY / ARM / WAIST / LEG)
  pigmentSlotLabels: { helm: 'Head', body: 'Chest', arm: 'Arm', wst: 'Waist', leg: 'Leg' },
  pigmentCloth: false,
  pigmentPalico: false,
  pigmentBoard: null,
  // the game's Rainbow pigment (ARMOR_COLOR_RAINBOW) is not read: its table and timing are in the exe
  pigmentRainbow: null,
  pigmentDeviants: false,
};
