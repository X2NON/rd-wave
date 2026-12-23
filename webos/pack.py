"""Builds RD Wave for LG TVs (webOS): an app folder (the same page as the PC and phone apps, plus host.js, player.js
and lg.css) and its .ipk, laid out as webOS's own packaging tools lay it out:
  an ar archive: debian-binary ("2.0"), control.tar.gz (control), data.tar.gz (usr/palm/applications/<app>/...,
  usr/palm/services/<service>/..., usr/palm/packages/<app>/packageinfo.json).
python webos/pack.py <version a.b.c> <config.js text file> <out dir> [--test]"""
import gzip, io, json, os, re, shutil, sys, tarfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP, SERVICE = 'com.rdwave.app', 'com.rdwave.app.service'

def expand_inset(css):
    """inset: a [b [c [d]]] -> top/right/bottom/left, for LG browsers before 2022 (Chromium 87)."""
    def one(m):
        v = m.group(2).strip()
        imp = ''
        if v.endswith('!important'): v, imp = v[:-10].strip(), ' !important'
        p, cur, depth = [], '', 0
        for ch in v:   # split on spaces outside brackets: calc(52px + var(--a, env(b))) is one value
            depth += (ch == '(') - (ch == ')')
            if ch.isspace() and depth == 0:
                if cur: p.append(cur); cur = ''
            else: cur += ch
        if cur: p.append(cur)
        if not 1 <= len(p) <= 4: return m.group(0)
        if len(p) == 1: p = p * 4
        elif len(p) == 2: p = [p[0], p[1], p[0], p[1]]
        elif len(p) == 3: p = [p[0], p[1], p[2], p[1]]
        t, r, b, l = p
        return '%stop: %s%s; right: %s%s; bottom: %s%s; left: %s%s%s' % (m.group(1), t, imp, r, imp, b, imp, l, imp, m.group(3))
    return re.sub(r'(^|[;{\s])inset:\s*([^;}]+?)(\s*[;}])', one, css)

def stage(version, config, out, test):
    app = os.path.join(out, 'app')
    svc = os.path.join(out, 'service')
    for d in (app, svc):
        if os.path.isdir(d): shutil.rmtree(d)
    shutil.copytree(os.path.join(ROOT, 'wave'), app, ignore=shutil.ignore_patterns('config.js', 'panel*', 'yt.html', 'anthropic-sdk.js'))
    shutil.copytree(os.path.join(ROOT, 'webos', 'service'), svc)
    for f in ('host.js', 'player.js', 'lg.css'):
        shutil.copy(os.path.join(ROOT, 'webos', f), os.path.join(app, f))
    shutil.copy(config, os.path.join(app, 'config.js'))
    # the page: host.js first, player.js after app.js, lg.css after app.css; older-browser CSS
    p = os.path.join(app, 'index.html')
    s = open(p, encoding='utf-8').read()
    s = s.replace('<link rel="stylesheet" href="app.css">', '<link rel="stylesheet" href="app.css">\n<link rel="stylesheet" href="lg.css">', 1)
    s = s.replace('  <script src="config.js"></script>', '  <script src="host.js"></script>\n  <script src="config.js"></script>', 1)
    s = s.replace('  <script src="app.js"></script>', '  <script src="app.js"></script>\n  <script src="player.js"></script>', 1)
    # the Claude toolkit is only for room games (not on the TV), and its syntax stops 2020-21 TVs' browsers
    s = s.replace('  <script src="vendor/anthropic-sdk.js"></script>\n', '', 1)
    assert 'anthropic-sdk' not in s
    assert s.count('host.js') == 1 and s.count('player.js') == 1 and s.count('lg.css') == 1
    open(p, 'w', encoding='utf-8', newline='\n').write(s)
    c = os.path.join(app, 'app.css')
    # LG browsers before 2022 drop a whole rule over ":focus-visible"; on a TV every focus is the remote's anyway
    css = expand_inset(open(c, encoding='utf-8').read()).replace(':focus-visible', ':focus')
    assert 'inset:' not in css and len(css) > 10000
    open(c, 'w', encoding='utf-8', newline='\n').write(css)
    # icons and the splash screen, from the phone app's icon
    from PIL import Image
    icon = Image.open(os.path.join(ROOT, 'android', 'res', 'mipmap-xxxhdpi', 'ic_launcher.png')).convert('RGBA')
    icon.resize((80, 80), Image.LANCZOS).save(os.path.join(app, 'icon.png'))
    icon.resize((130, 130), Image.LANCZOS).save(os.path.join(app, 'largeIcon.png'))
    splash = Image.new('RGBA', (1920, 1080), (5, 11, 24, 255))
    big = icon.resize((280, 280), Image.LANCZOS)
    splash.alpha_composite(big, (820, 400))
    splash.convert('RGB').save(os.path.join(app, 'splash.png'))
    info = {
        'id': APP, 'version': version, 'vendor': 'RD Wave', 'type': 'web', 'main': 'index.html',
        'title': 'RD Wave' + (' Test' if test else ''), 'icon': 'icon.png', 'largeIcon': 'largeIcon.png',
        'splashBackground': 'splash.png', 'iconColor': '#050b18', 'resolution': '1920x1080',
        'disableBackHistoryAPI': True, 'appDescription': 'Real-Debrid films and shows, together'
    }
    json.dump(info, open(os.path.join(app, 'appinfo.json'), 'w', encoding='utf-8'), indent=2)
    return app, svc

def tar_gz(entries, mtime):
    """entries: [(name, bytes or None for a directory, mode)] -> gzipped tar bytes."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode='w', format=tarfile.GNU_FORMAT) as t:
        for name, data, mode in entries:
            ti = tarfile.TarInfo(name)
            ti.mtime, ti.uid, ti.gid, ti.uname, ti.gname, ti.mode = mtime, 0, 5000, '', '', mode
            if data is None:
                ti.type = tarfile.DIRTYPE
                t.addfile(ti)
            else:
                ti.size = len(data)
                t.addfile(ti, io.BytesIO(data))
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, mode='wb', mtime=mtime) as g: g.write(raw.getvalue())
    return out.getvalue()

def tree(src, dest, entries, dirs):
    def mkdir(d):
        parts = d.strip('/').split('/')
        for i in range(1, len(parts) + 1):
            p = '/'.join(parts[:i]) + '/'
            if p not in dirs: dirs.add(p); entries.append((p, None, 0o777))
    mkdir(dest)
    size = 0
    for base, ds, fs in os.walk(src):
        ds.sort()
        rel = os.path.relpath(base, src).replace('\\', '/')
        here = dest + ('' if rel == '.' else '/' + rel)
        mkdir(here)
        for f in sorted(fs):
            data = open(os.path.join(base, f), 'rb').read()
            size += len(data)
            entries.append((here + '/' + f, data, 0o644))
    return size

def ar(members, mtime):
    out = io.BytesIO()
    out.write(b'!<arch>\n')
    for name, data in members:
        head = '%-16s%-12d%-6d%-6d%-8o%-10d`\n' % (name, mtime, 0, 0, 0o100644, len(data))
        assert len(head) == 60
        out.write(head.encode('ascii'))
        out.write(data)
        if len(data) % 2: out.write(b'\n')
    return out.getvalue()

def main():
    version, config, out = sys.argv[1], sys.argv[2], sys.argv[3]
    test = '--test' in sys.argv
    assert re.match(r'^\d+\.\d+\.\d+$', version), 'version must be like 1.0.0'
    os.makedirs(out, exist_ok=True)
    app, svc = stage(version, config, out, test)
    mtime = int(time.time())
    entries, dirs = [], set()
    size = tree(app, 'usr/palm/applications/' + APP, entries, dirs)
    size += tree(svc, 'usr/palm/services/' + SERVICE, entries, dirs)
    pkg = (json.dumps({'app': APP, 'id': APP, 'services': [SERVICE], 'version': version}, indent=2) + '\n').encode()
    tree_dir = 'usr/palm/packages/' + APP
    for i, part in enumerate(tree_dir.split('/')):
        p = '/'.join(tree_dir.split('/')[:i + 1]) + '/'
        if p not in dirs: dirs.add(p); entries.append((p, None, 0o777))
    entries.append((tree_dir + '/packageinfo.json', pkg, 0o644))
    size += len(pkg)
    control = ('Package: %s\nVersion: %s\nSection: misc\nPriority: optional\nArchitecture: all\nInstalled-Size: %d\n'
               'Maintainer: N/A <nobody@example.com>\nDescription: This is a webOS application.\n'
               'webOS-Package-Format-Version: 2\nwebOS-Packager-Version: x.y.x\n') % (APP, version, size)
    ipk = ar([('debian-binary', b'2.0\n'),
              ('control.tar.gz', tar_gz([('control', control.encode(), 0o644)], mtime)),
              ('data.tar.gz', tar_gz(entries, mtime))], mtime)
    name = os.path.join(out, 'RDWave-LG' + ('-test' if test else '') + '.ipk')
    open(name, 'wb').write(ipk)
    print('built: %s (%d KB, %d files)' % (name, len(ipk) // 1024, sum(1 for e in entries if e[1] is not None)))

main()
