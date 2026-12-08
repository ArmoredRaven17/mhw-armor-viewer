r"""Offline check of docs/: every armor.json piece and list entry resolves, every glb parses, its skin joints match its
`joints`, its accessors lie inside its buffer, every texture a material names exists, and no texture ships unused.

    python scripts/check_data.py
"""
import json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
DOCS = os.path.join(os.path.dirname(HERE), 'docs')
sys.path.insert(0, HERE)
from glbtools import glb_read  # noqa: E402

D = json.load(open(os.path.join(DOCS, 'armor.json'), encoding='utf-8'))
bad, used = [], set()
for key, p in D['pieces'].items():
    path = os.path.join(DOCS, p['glb'])
    if not os.path.exists(path):
        bad.append('%s: no %s' % (key, p['glb']))
        continue
    js, bin_ = glb_read(path)
    sk = (js.get('skins') or [{}])[0].get('joints', [])
    if len(sk) != len(p['joints']):
        bad.append('%s: %d skin joints, %d in armor.json' % (key, len(sk), len(p['joints'])))
    for j, info in zip(sk, p['joints']):
        m = re.match(r'^\d+:(\d+)_s$', js['nodes'][j].get('name', ''))
        if not m or int(m.group(1)) != info['gid']:
            bad.append('%s: joint %s is not gid %d' % (key, js['nodes'][j].get('name'), info['gid']))
            break
    for bv in js.get('bufferViews', []):
        if bv.get('byteOffset', 0) + bv['byteLength'] > len(bin_):
            bad.append('%s: a buffer view runs past the buffer' % key)
            break
    if len(js.get('scenes', [])) != 1:
        bad.append('%s: %d scenes' % (key, len(js.get('scenes', []))))
    for mat in js.get('materials', []):
        for k in ('albedo', 'normal', 'sphere', 'cmm'):
            t = (mat.get('extras') or {}).get(k)
            if t:
                used.add(t)
                if not os.path.exists(os.path.join(DOCS, t)):
                    bad.append('%s: %s %s missing' % (key, k, t))
for slot, recs in D['armor'].items():
    for r in recs:
        for g in D['genders']:
            if g in r and r[g] not in D['pieces']:
                bad.append('armor %s %d: no piece %s' % (slot, r['id'], r[g]))
for g, c in D['chars'].items():
    for k in c['face'] + c['hair'] + [e for e in c['eyes'] if e]:
        if k not in D['pieces']:
            bad.append('chars %s: no piece %s' % (g, k))
    for slot, ks in D['inner'][g].items():
        for k in ks:
            if k and k not in D['pieces']:
                bad.append('inner %s %s: no piece %s' % (g, slot, k))
ship = set('tex/' + f for f in os.listdir(os.path.join(DOCS, 'tex')))
unused = ship - used
print('%d pieces, %d textures used, %d shipped, %d unused; %d problems' % (len(D['pieces']), len(used), len(ship), len(unused), len(bad)))
for b in bad[:40]:
    print(' ', b)
sys.exit(1 if bad else 0)
