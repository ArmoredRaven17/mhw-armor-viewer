"""Publish the textures and models on their own GitHub Pages sites (adapted from the MH Rise Armor Viewer's
scripts/publish_split.py, itself the MHW Monster Viewer's; Raven, 2026-12-08: "Once pushed, deploy the github page").

WHY: a published Pages site may be no larger than 1 GB (docs.github.com, "GitHub Pages limits") and one repo publishes
one site. docs/tex, docs/wtex and docs/models are 5.7 GB, so they are not in the viewer's repo at all (.gitignore) and
are published from repos <PREFIX><n>, each its own Pages site under BUDGET. Pages answers any origin
(Access-Control-Allow-Origin: *), so the page fetches those files by URL: docs/asset-sites.json (written here, served by
the main site) says which site holds which unit, and docs/render/piece.js assetUrl rewrites a file's path when the page
is served from github.io. Served from this machine every file is local.

THE UNITS (RULES): a folder too big for one site is divided by a rule the page can compute from the file's path alone.
  'char'  a flat folder of hash-named files (tex, wtex): one unit a first character, "tex/0" .. "tex/f"
  'dir'   a folder of folders (models): one unit a subfolder, "models/f", "models/wp" ...
A unit over BUDGET by itself has to be divided further (a new rule here and in assetUrl).

Assignments are STABLE: a unit keeps its site across runs (asset-sites.json is read back), so a rebuild only touches the
sites whose files changed. New units go to the first site with room (PACK, lower than BUDGET so a site can grow), else a
new site; units that no longer exist are dropped.

THE ORDER (Raven, 2026-12-08: "a site is not fully live until it loads without errors"): the asset sites FIRST, the
main site LAST. `push` ends with `verify`: every asset site's deploy has to have succeeded and one file of every unit
has to come back from its site, whole and with the cross-origin header, before the viewer's own repo is pushed. The
first publish pushed the main site while sites 4-7 were still uploading, and the live page showed "The source image
could not be decoded" until they were up. A deploy can also fail on GitHub's side with the files uploaded ("No
artifacts named github-pages were found"): `verify` starts it again.

ADDING BEFORE REMOVING: `push` never deletes a file from a site; a file the build dropped, or a unit that moved to
another site, stays where it was, so the page that is live now keeps finding everything while the new one goes up.
The full order of a republish: `push` (asset sites, verified) -> push the viewer's repo -> open the live page ->
`prune` (removes the stale files). A site that grows over BUDGET has its last units moved to a site with room (plan).

usage (from the viewer folder):
  python scripts/publish_split.py plan     assign units to sites, write docs/asset-sites.json, print the sizes
  python scripts/publish_split.py stage    plan, then build each site's repo under STAGE (hard links) and commit
  python scripts/publish_split.py push     stage, then create missing GitHub repos (public), turn Pages on (GitHub
                                           Actions), push, and verify. Needs `gh` logged in.
  python scripts/publish_split.py prune    stage with the files no unit names any more removed, push, verify: run it
                                           only AFTER the main site that no longer names them is live
  python scripts/publish_split.py verify   wait for every asset site's deploy (starting a failed one again) and fetch
                                           one file of every unit; exits 1 unless all of it is live
"""
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
DOCS = os.path.join(REPO, 'docs')

# ---- settings -------------------------------------------------------------------------------------------------------
OWNER = 'ArmoredRaven17'
MAIN = 'mhw-armor-viewer'                          # the main site (page, JSON, motions)
PREFIX = 'mhw-armor-viewer-assets-'                # site n is OWNER/PREFIX<n>
RULES = {'tex': 'char', 'wtex': 'char', 'models': 'dir'}   # docs/<folder> -> how it is divided into units
STAGE = os.path.join(os.path.dirname(REPO), 'MHW-Armor-Asset-Sites')   # where the site repos are built
BUDGET = 900 * 1000 * 1000                         # bytes per site, under the 1 GB cap
PACK = 800 * 1000 * 1000                           # a new unit joins a site only up to this, leaving room to grow
BRANCH = 'master'
GIT_IDENTITY_FROM = REPO                           # a repo whose local user.name / user.email to use
APP = 'MHW Armor Viewer'
TITLE = APP + ' assets'
GAME_NOTICE = ('Monster Hunter: World, Monster Hunter World: Iceborne and all of their models, textures, animations and '
               'data are © CAPCOM CO., LTD. All rights reserved. This is an unofficial, non-commercial fan project, not '
               'affiliated with, endorsed by, or supported by Capcom. Every asset was extracted from a personally owned '
               'copy of the game (the PC release) and is shown for reference only.')
AI_USE = ("Anthropic's [Claude Code](https://claude.com/claude-code) was used for decoding the game files, extracting "
          'assets, code generation and code assistance. However, this app was manually reviewed, tested, validated '
          'and revised by me.')
# ---------------------------------------------------------------------------------------------------------------------

SITES_JSON = os.path.join(DOCS, 'asset-sites.json')
MAIN_URL = 'https://%s.github.io/%s/' % (OWNER.lower(), MAIN)
BASE_URL = 'https://%s.github.io/%s' % (OWNER.lower(), PREFIX)
WORKFLOW = """# Publishes this repo's files to GitHub Pages (the same workflow as the viewer's own repo).
name: Deploy Pages

on:
  push:
    branches: [%s]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/configure-pages@v5
      - uses: actions/upload-pages-artifact@v3
        with:
          path: .
      - id: deployment
        uses: actions/deploy-pages@v4
""" % BRANCH


def units():
    """{unit key: {path relative to docs/ (forward slashes): size}} for every folder in RULES."""
    out = {}
    for folder, rule in sorted(RULES.items()):
        d = os.path.join(DOCS, folder)
        if not os.path.isdir(d):
            sys.exit('docs/%s is not there (run scripts/build_viewer.py)' % folder)
        for name in sorted(os.listdir(d)):
            p = os.path.join(d, name)
            if rule == 'char':
                if os.path.isfile(p):
                    out.setdefault('%s/%s' % (folder, name[0]), {})['%s/%s' % (folder, name)] = os.path.getsize(p)
            elif os.path.isdir(p):
                u = out.setdefault('%s/%s' % (folder, name), {})
                for r, _, fs in os.walk(p):
                    for f in fs:
                        full = os.path.join(r, f)
                        u[os.path.relpath(full, DOCS).replace(os.sep, '/')] = os.path.getsize(full)
            else:
                sys.exit('docs/%s/%s: a file beside the subfolders, which the "dir" rule cannot place' % (folder, name))
    return out


def plan():
    us = units()
    sz = {k: sum(v.values()) for k, v in us.items()}
    old = {}
    if os.path.exists(SITES_JSON):
        old = json.load(open(SITES_JSON, encoding='utf-8')).get('units', {})
    sites = {}
    for k, n in old.items():
        if k in sz:
            sites.setdefault(int(n), []).append(k)
    placed = {k for ks in sites.values() for k in ks}
    used = {n: sum(sz[k] for k in ks) for n, ks in sites.items()}
    for k in sorted(sz):                              # new units, in key order
        if k in placed:
            continue
        n = next((n for n in sorted(sites) if used[n] + sz[k] <= PACK), None)
        if n is None:
            n = max(sites, default=0) + 1
            sites[n], used[n] = [], 0
        sites[n].append(k)
        used[n] += sz[k]
    for n in sorted(sites):                           # a site grown over BUDGET: its last units move to a site with room
        sites[n].sort()
        while used[n] > BUDGET and len(sites[n]) > 1:
            k = sites[n].pop()
            used[n] -= sz[k]
            m = next((m for m in sorted(sites) if m != n and used[m] + sz[k] <= PACK), None)
            if m is None:
                m = max(sites) + 1
                sites[m], used[m] = [], 0
            sites[m].append(k)
            used[m] += sz[k]
            print('moved %s: site %d -> site %d' % (k, n, m))
    for n in sorted(sites):
        sites[n].sort()
        print('site %d: %4.0f MB%s  %s' % (n, used[n] / 1e6, '  OVER BUDGET' if used[n] > BUDGET else '',
                                           ' '.join(sites[n])))
        if used[n] > 1e9:
            sys.exit('site %d is over 1 GB: move a unit out by hand in %s' % (n, SITES_JSON))
    tracked = subprocess.run(['git', 'ls-files', 'docs'], cwd=REPO, capture_output=True, text=True).stdout.split('\n')
    main = sum(os.path.getsize(os.path.join(REPO, f)) for f in tracked if f and os.path.exists(os.path.join(REPO, f)))
    print('main site (the tracked files of docs/): %4.0f MB%s' % (main / 1e6, '  OVER BUDGET' if main > BUDGET else ''))
    if main > 1e9:
        sys.exit('the main site is over 1 GB: move another folder out')
    doc = {'_about': 'Which Pages site serves which unit of docs/ (scripts/publish_split.py). A unit is rules[folder]: '
                     '"char" = <folder>/<the file name\'s first character>, "dir" = <folder>/<subfolder>. Published, the '
                     'page fetches a file of a unit from base + n + "/" + <its path under docs/> (docs/render/piece.js '
                     'assetUrl); these folders are not in the main site.',
           'base': BASE_URL, 'budget': BUDGET, 'rules': RULES,
           'units': {k: str(n) for n in sorted(sites) for k in sites[n]}}
    with open(SITES_JSON, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print('wrote', SITES_JSON)
    return {str(n): {'units': sites[n], 'files': {p: s for k in sites[n] for p, s in us[k].items()}}
            for n in sorted(sites)}


def git(cwd, *args, check=True):
    return subprocess.run(['git', *args], cwd=cwd, check=check, capture_output=True, text=True).stdout.strip()


def sync(root, files, prune):
    """root holds `files` (paths under docs/) under the RULES folders: hard links (copies across drives); with `prune`,
    nothing else (see ADDING BEFORE REMOVING)."""
    for folder in (RULES if prune else ()):
        d = os.path.join(root, folder)
        for r, _, fs in os.walk(d):
            for f in fs:
                full = os.path.join(r, f)
                if os.path.relpath(full, root).replace(os.sep, '/') not in files:
                    os.remove(full)
    made = 0
    for rel in files:
        s, d = os.path.join(DOCS, *rel.split('/')), os.path.join(root, *rel.split('/'))
        if os.path.exists(d) and os.path.getsize(d) == os.path.getsize(s) and os.path.samefile(s, d):
            continue
        os.makedirs(os.path.dirname(d), exist_ok=True)
        if os.path.exists(d):
            os.remove(d)
        try:
            os.link(s, d)
        except OSError:
            shutil.copyfile(s, d)
        made += 1
    for folder in RULES:                              # folders left empty
        for r, ds, fs in os.walk(os.path.join(root, folder), topdown=False):
            if not ds and not fs and os.path.isdir(r) and not os.listdir(r):
                os.rmdir(r)
    return made


def site_readme(n, us):
    return ('# %s, part %d\n\nAsset files for the [%s](%s) (%s). They are served from here because a GitHub Pages '
            'site may hold at most 1 GB; the viewer loads them from this site. Not an app on its own.\n\nBuilt by '
            '`scripts/publish_split.py` in the viewer\'s repo, https://github.com/%s/%s.\n\n## Game content\n\n%s\n\n'
            '## AI Use\n\n%s\n'
            % (TITLE, n, APP, MAIN_URL, ', '.join('`%s`' % u for u in us), OWNER, MAIN, GAME_NOTICE, AI_USE))


def staged_size(root):
    return sum(os.path.getsize(os.path.join(r, f)) for folder in RULES
               for r, _, fs in os.walk(os.path.join(root, folder)) for f in fs)


def stage(sites, prune=False):
    name = git(GIT_IDENTITY_FROM, 'config', 'user.name')
    email = git(GIT_IDENTITY_FROM, 'config', 'user.email')
    os.makedirs(STAGE, exist_ok=True)
    for n, site in sites.items():
        root = os.path.join(STAGE, PREFIX + n)
        os.makedirs(root, exist_ok=True)
        if not os.path.isdir(os.path.join(root, '.git')):
            git(root, 'init', '-b', BRANCH)
        git(root, 'config', 'user.name', name)
        git(root, 'config', 'user.email', email)
        git(root, 'config', 'core.autocrlf', 'false')
        made = sync(root, site['files'], prune)
        held = staged_size(root)
        if held > 1e9:
            sys.exit('site %s would hold %.0f MB with the stale files kept: push the main site, then prune' % (n, held / 1e6))
        files = {
            'README.md': site_readme(int(n), site['units']),
            '.nojekyll': '',
            '.github/workflows/deploy-pages.yml': WORKFLOW,
            'index.html': ('<!DOCTYPE html><meta charset="utf-8"><title>%s, part %s</title>'
                           '<meta http-equiv="refresh" content="0; url=%s"><p>Asset files for the '
                           '<a href="%s">%s</a>.</p>\n' % (TITLE, n, MAIN_URL, MAIN_URL, APP)),
        }
        for rel, text in files.items():
            p = os.path.join(root, *rel.split('/'))
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, 'w', encoding='utf-8', newline='\n') as f:
                f.write(text)
        git(root, 'add', '-A')
        if git(root, 'status', '--porcelain'):
            git(root, 'commit', '-q', '-m', 'Assets for the %s: %s\n\nCo-Authored-By: Claude Opus 5.5 '
                '<noreply@anthropic.com>' % (APP, ', '.join(site['units'])))
            print('site %s: %d files linked, %.0f MB held, committed' % (n, made, held / 1e6), flush=True)
        else:
            print('site %s: no change' % n, flush=True)


def gh(*args, check=True):
    return subprocess.run(['gh', *args], check=check, capture_output=True, text=True)


def push(sites):
    for n in sites:
        repo = PREFIX + n
        root = os.path.join(STAGE, repo)
        full = '%s/%s' % (OWNER, repo)
        if gh('repo', 'view', full, check=False).returncode != 0:
            gh('repo', 'create', full, '--public', '--description',
               'Asset files for the %s, part %s (%s)' % (APP, n, MAIN_URL))
            print('created', full)
        if not git(root, 'remote', check=False):
            git(root, 'remote', 'add', 'origin', 'https://github.com/%s.git' % full)
        pages_on = gh('api', 'repos/%s/pages' % full, check=False).returncode == 0
        if pages_on:
            allow_branch(full)
        else:
            pages_on = enable_pages(full)
        print('pushing', full, '...', flush=True)
        for attempt in range(1, 5):                   # a push of this size can time out (HTTP 408): try again
            if subprocess.run(['git', 'push', '-u', 'origin', BRANCH], cwd=root).returncode == 0:
                break
            print('push failed (try %d of 4): %s' % (attempt, full), flush=True)
        else:
            sys.exit('could not push %s' % full)
        if not pages_on:                              # an empty repo may refuse Pages: turn it on now, then deploy
            if not enable_pages(full):
                sys.exit('could not turn Pages on for %s' % full)
            gh('workflow', 'run', 'deploy-pages.yml', '-R', full, '--ref', BRANCH)
            print('deploy started:', full)


def deployed(full, tries=3):
    """The site's latest deploy run, waited for; a failed one is started again (up to `tries` runs)."""
    for attempt in range(tries):
        run = None
        for _ in range(12):                           # a run appears a few seconds after a push
            r = gh('run', 'list', '-R', full, '--limit', '1', '--json', 'databaseId,status,conclusion', check=False)
            runs = json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else []
            if runs:
                run = runs[0]
                break
            time.sleep(5)
        if not run:
            return False
        if run['status'] != 'completed':
            subprocess.run(['gh', 'run', 'watch', str(run['databaseId']), '-R', full, '--exit-status', '--interval', '15'],
                           capture_output=True)
            continue                                  # read its conclusion on the next pass (not a new try)
        if run['conclusion'] == 'success':
            return True
        print('deploy failed, starting it again (%d of %d): %s' % (attempt + 1, tries, full), flush=True)
        gh('workflow', 'run', 'deploy-pages.yml', '-R', full, '--ref', BRANCH, check=False)
        time.sleep(10)
    r = gh('run', 'list', '-R', full, '--limit', '1', '--json', 'conclusion', '--jq', '.[0].conclusion', check=False)
    return r.stdout.strip() == 'success'


def verify(sites):
    """Every asset site deployed, and one file of every unit served whole with the cross-origin header."""
    bad = []
    for n in sites:
        full = '%s/%s' % (OWNER, PREFIX + n)
        if not deployed(full):
            bad.append('site %s: its deploy has not succeeded' % n)
    us = units()
    for n, site in sites.items():
        for u in site['units']:
            rel = sorted(us[u])[len(us[u]) // 2]
            url = '%s%s/%s' % (BASE_URL, n, rel)
            try:
                r = urllib.request.urlopen(urllib.request.Request(url, method='HEAD'), timeout=60)
                ok = (r.status == 200 and int(r.headers['Content-Length']) == us[u][rel]
                      and r.headers.get('Access-Control-Allow-Origin') == '*')
            except Exception as e:
                ok = False
            if not ok:
                bad.append('site %s, %s: %s is not served as built' % (n, u, url))
    for b in bad:
        print('NOT LIVE  ' + b)
    if bad:
        sys.exit('the asset sites are not all live: do NOT push the main site (%s) yet' % MAIN)
    print('all %d asset sites are live (%d units checked): the main site may be pushed' % (
        len(sites), sum(len(x['units']) for x in sites.values())))


def enable_pages(full):
    """Pages on, deployed by GitHub Actions. Turned on while the repo is empty, GitHub's github-pages environment allows
    only `main` to deploy (2026-12-05, the monster viewer: 'Branch "master" is not allowed to deploy to github-pages
    due to environment protection rules'), so BRANCH is added to its branch policies."""
    r = gh('api', '-X', 'POST', 'repos/%s/pages' % full, '-f', 'build_type=workflow', check=False)
    print('pages on (GitHub Actions):' if r.returncode == 0 else 'pages not on yet:', full,
          '' if r.returncode == 0 else r.stderr.strip()[:200])
    if r.returncode == 0:
        allow_branch(full)
    return r.returncode == 0


def allow_branch(full):
    have = gh('api', 'repos/%s/environments/github-pages/deployment-branch-policies' % full,
              '--jq', '.branch_policies[].name', check=False).stdout.split()
    if BRANCH not in have:
        gh('api', '-X', 'POST', 'repos/%s/environments/github-pages/deployment-branch-policies' % full,
           '-f', 'name=' + BRANCH, '-f', 'type=branch', check=False)
        print('github-pages environment: %s may deploy' % BRANCH, full)


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'plan'
    d = plan()
    if cmd in ('stage', 'push', 'prune'):
        stage(d, prune=cmd == 'prune')
    if cmd in ('push', 'prune'):
        push(d)
    if cmd in ('push', 'prune', 'verify'):
        verify(d)
