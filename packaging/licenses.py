#!/usr/bin/env python3
"""Writes the third-party notices for one AppImage into its AppDir.

Sources of truth: cargo metadata (Cargo.lock), ui/package-lock.json, the files linuxdeploy put into
the AppDir (traced to their Ubuntu packages), the crates of the bundled Foundry (worked out by the
Containerfile), and packaging/licenses/ for what no tool lists.
Runs in the build container, at the repository root, after `tauri build`.
"""
import argparse, glob, hashlib, json, os, platform, re, subprocess, sys

sys.dont_write_bytecode = True  # packaging/ is the source tree
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import crates

FOUNDRY_CRATES = '/usr/local/share/foundry-crates.json'
# Licences that ask for more than keeping the notice.
CONDITIONS = {
    'AGPL': 'network and source-code obligations',
    'LGPL': 'ship the licence, offer the source of the library, and let users replace it',
    'GPL': 'copyleft: distribution requires the source under the same licence',
    'MPL': 'the source of the covered files must be available',
    'EPL': 'the source of the covered files must be available',
    'CDDL': 'the source of the covered files must be available',
    'OFL': 'the font may not be sold on its own, and modified versions must be renamed',
    'CC-BY': 'attribution is required',
}
FORBIDS = re.compile(r'CC-BY-NC|non-?commercial use only|may not be (re)?distributed|proprietary', re.I)

# Vendored code whose licence file says it is one of these is treated as under it.
COPYLEFT_TEXTS = (('LGPL', re.compile(r'GNU (LESSER|LIBRARY) GENERAL PUBLIC LICENSE', re.I)),
                  ('GPL', re.compile(r'^\s*GNU GENERAL PUBLIC LICENSE', re.I)),
                  ('MPL', re.compile(r'^\s*Mozilla Public License', re.I)))
# Copyleft whose source is published next to the AppImages.
WANTS_SOURCE = {'AGPL', 'GPL', 'LGPL', 'MPL', 'EPL', 'CDDL'}

texts = {}  # digest -> (label, text)


def keep(text):
    text = crates.normalised(text)
    digest = hashlib.sha256(text.encode()).hexdigest()
    texts.setdefault(digest, (f'T{len(texts) + 1}', text))
    return texts[digest][0]


read = crates.read


def standard_text(identifier):
    """The standard text of a licence, or None if none is kept here."""
    name = re.sub(r'(-or-later|-only|\+)$', '', identifier)
    for path in (os.path.join('packaging/licenses/spdx', name + '.txt'),
                 'LICENSE-APACHE' if name == 'Apache-2.0' else '',
                 os.path.join('/usr/share/common-licenses', name)):
        if path and os.path.isfile(path):
            return read(path)
    return None


def family(identifier):
    return next((f for f in CONDITIONS if identifier.upper().startswith(f)), None)


def conditions(expression):
    """Families that apply to an SPDX expression however its OR alternatives are chosen."""
    tokens = re.findall(r'\(|\)|[^\s()]+', expression.replace('/', ' OR '))

    def any_of():
        options = [all_of()]
        while tokens and tokens[0].upper() == 'OR':
            tokens.pop(0)
            options.append(all_of())
        return min(options, key=len)

    def all_of():
        found = one()
        while tokens and tokens[0].upper() in ('AND', 'WITH'):
            exception = tokens.pop(0).upper() == 'WITH'
            rest = one()
            found = found if exception else found | rest
        return found

    def one():
        if not tokens:
            return set()
        token = tokens.pop(0)
        if token == '(':
            inner = any_of()
            if tokens:
                tokens.pop(0)
            return inner
        return {family(token)} - {None}

    return any_of()


def rust_crates():
    triple = f'{platform.machine()}-unknown-linux-gnu'
    meta = json.loads(subprocess.check_output(
        ['cargo', 'metadata', '--format-version', '1', '--locked', '--filter-platform', triple,
         '--manifest-path', 'src-tauri/Cargo.toml']))
    checksums = crates.lock_checksums('Cargo.lock')
    members = set(meta['workspace_members'])
    for package in crates.shipped(meta, {'foundry-studio'}):
        if package['id'] not in members:
            entry = crates.describe(package)
            entry['download'] = crates.download(package, checksums)
            yield entry


def shipped_npm(lock):
    """Lock entries that end up in the bundle: runtime dependencies, and devDependencies the UI imports."""
    packages = lock['packages']
    shipped = {path for path, p in packages.items() if path and not p.get('dev') and not p.get('devOptional')}
    imported = set()
    for path in glob.glob('ui/src/**/*.ts*', recursive=True):
        if not re.search(r'\.test\.tsx?$', path):
            for spec in re.findall(r'''(?:from\s+|import\s*\(\s*|import\s+)['"]([^.'"][^'"]*)['"]''', read(path)):
                parts = spec.split('/')
                imported.add('/'.join(parts[:2] if spec.startswith('@') else parts[:1]))
    todo = [f'node_modules/{n}' for n in packages[''].get('devDependencies', {}) if n in imported]
    while todo:
        path = todo.pop()
        if path in packages and path not in shipped:
            shipped.add(path)
            todo += [f'node_modules/{n}' for n in packages[path].get('dependencies', {})]
    return sorted(shipped)


def npm_packages():
    lock = json.loads(read('ui/package-lock.json'))
    for path in shipped_npm(lock):
        entry = lock['packages'][path]
        directory = os.path.join('ui', path)
        if not os.path.isdir(directory):
            if entry.get('optional') or entry.get('peer'):
                continue
            sys.exit(f'licenses.py: {directory} is missing')
        manifest = json.loads(read(os.path.join(directory, 'package.json')))
        author = manifest.get('author', '')
        author = author.get('name', '') if isinstance(author, dict) else author
        licence = entry.get('license') or manifest.get('license') or 'NONE DECLARED'
        yield {'name': path.split('node_modules/')[-1], 'version': entry['version'], 'licence': licence,
               'authors': author, 'files': crates.licence_files(directory)}


def dpkg_index():
    by_path, by_name = {}, {}
    for listing in sorted(glob.glob('/var/lib/dpkg/info/*.list')):
        package = os.path.basename(listing)[:-5]
        for line in read(listing).splitlines():
            by_path[line] = package
            by_name.setdefault(os.path.basename(line), []).append((line, package))
    return by_path, by_name


def owner(relative, by_path, by_name):
    for candidate in ('/' + relative, '/' + relative.removeprefix('usr/')):
        if candidate in by_path and not os.path.isdir(candidate):
            return by_path[candidate]
    matches = [(path, package) for path, package in by_name.get(os.path.basename(relative), []) if os.path.isfile(path)]
    matches.sort(key=lambda m: ('-linux-gnu' not in m[0], m[0]))
    return matches[0][1] if matches else None


# What the build itself puts into the AppDir, and the copyright files linuxdeploy copies along.
OWN = re.compile(r'^(AppRun|AppRun\.wrapped|apprun-hooks/.*|.*\.desktop|.*[Ff]oundry[ -]?[Ss]tudio.*\.png'
                 r'|usr/bin/foundry-studio|usr/lib/Foundry Studio/.*|usr/share/doc/.*)$')


def system_packages(appdir):
    by_path, by_name = dpkg_index()
    found, generated = {}, []
    for directory, dirs, files in os.walk(appdir):
        dirs.sort()
        for name in sorted(files):
            path = os.path.join(directory, name)
            relative = os.path.relpath(path, appdir)
            if os.path.islink(path) or OWN.match(relative):
                continue
            package = owner(relative, by_path, by_name)
            if package:
                found.setdefault(package, []).append(relative)
                continue
            with open(path, 'rb') as f:
                if f.read(4) == b'\x7fELF':
                    sys.exit(f'licenses.py: no Ubuntu package owns {relative}; its licence is unknown')
            generated.append(relative)
    sources = {}
    for package, files in found.items():
        source, version = subprocess.check_output(
            ['dpkg-query', '-W', '-f=${source:Package}\t${source:Version}', package], text=True).split('\t')
        entry = sources.setdefault((source, version), {'packages': set(), 'files': [], 'copyright': set()})
        name = package.split(':')[0]
        entry['packages'].add(name)
        entry['files'] += files
        copyright = f'/usr/share/doc/{name}/copyright'
        if os.path.exists(copyright):
            entry['copyright'].add(copyright)
    return sorted(sources.items()), generated


def debian_licences(text):
    found = {n.strip() for n in re.findall(r'^License:[ \t]*(\S.*)$', text, re.M)}
    common = set(re.findall(r'/usr/share/common-licenses/([A-Za-z0-9.+-]*[A-Za-z0-9+])', text))
    if not found:  # older, free-form copyright files
        found = common | {f for f, phrase in (('LGPL', 'Lesser General Public'), ('LGPL', 'Library General Public'),
                                               ('MPL', 'Mozilla Public License'), ('GPL', 'GNU General Public'))
                          if phrase in text}
    return found, common


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--appdir', required=True)
    parser.add_argument('--flavor', choices=('slim', 'full'), default='slim')
    parser.add_argument('--sources', help='write the sources that must be offered to this file')
    a = parser.parse_args()

    forbidden, conditioned, body = [], {}, []
    offered, without_text, unread = [], [], []

    def note(component, licence, families):
        for f in sorted(families):
            conditioned.setdefault(f, []).append(component)
        if FORBIDS.search(licence) or licence == 'NONE DECLARED':
            forbidden.append(f'{component}: {licence}')
        elif licence == 'see text':
            unread.append(component)

    def section(title):
        body.extend(['', title, '=' * len(title), ''])

    def component(name, version, licence, refs, extra=''):
        refs = ' '.join(f'[{r}]' for r in dict.fromkeys(refs)) or '(the package carries no licence file)'
        body.append(f'{name} {version} — {licence} {refs}{extra}')

    def package(item):
        """A crate or npm package: its own texts, else the standard ones, then those of what it vendors."""
        name, licence = f"{item['name']} {item['version']}", item['licence']
        refs = [keep(text) for part, text in item['files'] if not part]
        extra = ''
        if not refs:
            tokens = [t for t in re.findall(r'[^\s()/]+', licence) if t.upper() not in ('AND', 'OR', 'WITH')]
            found = {t: standard_text(t) for t in tokens} if licence not in ('NONE DECLARED', 'see text') else {}
            refs = [keep(text) for text in found.values() if text]
            missing = [t for t, text in found.items() if not text]
            # With a choice of licences one text is enough.
            if not refs or (missing and not re.search(r'\bOR\b|/', licence)):
                without_text.append(f'{name}: {licence}')
            elif refs:
                extra += '\n  The package ships no licence file; the text is the standard one of the declared licence.'
            if item['authors']:
                extra += f"\n  Authors: {item['authors']}"
        vendored = {}
        for part, text in item['files']:
            if part:
                vendored.setdefault(part, []).append(text)
        families = conditions(licence)
        for part, part_texts in vendored.items():
            labels = ' '.join(f'[{r}]' for r in dict.fromkeys(map(keep, part_texts)))
            extra += f'\n  Vendored code in {part}/: {labels}'
            for f, phrase in COPYLEFT_TEXTS:
                if any(phrase.search(t[:600]) for t in part_texts):
                    families = families | {f}
                    conditioned.setdefault(f, []).append(f'{name}, vendored code in {part}/')
        component(item['name'], item['version'], licence, refs, extra)
        note(name, licence, conditions(licence))
        if families & WANTS_SOURCE:
            if item.get('download'):
                offered.append('url ' + ' '.join(item['download']))
            elif item.get('source'):
                without_text.append(f'{name}: the source to offer for it could not be determined')

    section('Foundry Studio')
    component('foundry-studio', json.loads(read('src-tauri/tauri.conf.json'))['version'], 'MIT OR Apache-2.0',
              [keep(read('LICENSE-MIT')), keep(read('LICENSE-APACHE'))])

    section('Bundled programs and sources')
    forge_std = 'samples/_lib/forge-std'
    component('forge-std', '(copied into new projects)', 'MIT OR Apache-2.0',
              [keep(text) for _, text in crates.licence_files(forge_std)])
    foundry = None
    if a.flavor == 'full':
        version = read('packaging/foundry.sha256').split()[1].split('_')[1]
        foundry = json.loads(read(FOUNDRY_CRATES))
        if foundry.get('version') != version:
            sys.exit(f"licenses.py: the image lists the crates of Foundry {foundry.get('version')}, "
                     f'but {version} is bundled. Update the foundry stage of packaging/Containerfile.')
        source = f"https://github.com/foundry-rs/foundry/archive/{foundry['commit']}.tar.gz"
        component('Foundry (forge, cast, anvil, chisel)', version, 'MIT OR Apache-2.0',
                  [keep(read('packaging/licenses/foundry-LICENSE-MIT')), keep(read('LICENSE-APACHE'))],
                  f'\n  Source: https://github.com/foundry-rs/foundry/tree/{version}'
                  '\n  The Rust crates compiled into these four programs are listed further down.')
        usb = foundry['libusb']
        if usb:
            # The graph resolves features for all of Foundry at once; the programs' symbols say which have it.
            linked = []
            for program in usb['binaries']:
                with open(os.path.join(a.appdir, 'usr/lib/Foundry Studio/foundry', program), 'rb') as f:
                    if b'libusb_init' in f.read():
                        linked.append(program)
            usb['binaries'] = linked or usb['binaries']
            where = ' and '.join(usb['binaries']) + (' (seen in their symbols)' if linked else ' (from the dependency graph)')
            item = next(p for p in foundry['packages'] if p['name'] == 'libusb1-sys')
            refs = [keep(text) for part, text in item['files'] if part.split('/')[0] == 'libusb']
            if not refs:
                sys.exit('licenses.py: libusb1-sys no longer carries the licence of libusb')
            component('libusb', usb['version'], 'LGPL-2.1-or-later', refs,
                      f'\n  Statically linked into {where}.'
                      f"\n  Source: {item['download'][2]} (its libusb/ folder)."
                      f'\n  To link them against another libusb, rebuild Foundry from {source}')
            note(f"libusb {usb['version']} (static, in {', '.join(usb['binaries'])})", 'LGPL-2.1-or-later', {'LGPL'})
            offered.append('url ' + ' '.join(item['download']))
            offered.append(f"url {foundry['sha256']} foundry-{foundry['commit']}.tar.gz {source}")
    component('AppImage type2-runtime', '20251108', 'MIT; statically links libfuse (LGPL-2.1), squashfuse (BSD-2-Clause), zstd (BSD-3-Clause), zlib and musl (MIT)',
              [keep(read('packaging/licenses/appimage-runtime-LICENSE'))],
              '\n  Source: https://github.com/AppImage/type2-runtime/tree/20251108')
    note('AppImage type2-runtime (static libfuse)', 'LGPL-2.1', {'LGPL'})
    component('AppRun (AppImageKit)', '', 'MIT', [keep(read('packaging/licenses/apprun-LICENSE'))])
    component('linuxdeploy GTK hook script', '', 'MIT', [keep(read('packaging/licenses/linuxdeploy-plugin-gtk-LICENSE'))])
    component('Rust standard library', subprocess.check_output(['rustc', '--version'], text=True).split()[1],
              'MIT OR Apache-2.0', [keep(standard_text('MIT')), keep(standard_text('Apache-2.0'))],
              '\n  Compiled into the application'
              + (" (Foundry's programs contain the one of the toolchain they were built with)." if foundry else '.'))

    section('Rust crates (compiled into the application)')
    for item in rust_crates():
        package(item)
    if foundry:
        section("Rust crates (compiled into Foundry's programs)")
        body.extend([f"From Cargo.lock of commit {foundry['commit']}, with the features of Foundry's release build.",
                     'A superset: it includes procedural macros and whatever only one of the programs uses,',
                     'and features are resolved for the whole workspace.', ''])
        for item in foundry['packages']:
            package(item)
    section('JavaScript packages and fonts (bundled into the interface)')
    for item in npm_packages():
        package(item)
        if item['name'] == 'monaco-editor':
            note('Codicons, the icon font inside monaco-editor', 'CC-BY-4.0', {'CC-BY'})

    section('System libraries from Ubuntu 22.04 (unmodified shared libraries, under usr/)')
    body.append('Source of each: https://launchpad.net/ubuntu/+source/<source package>/<version>')
    sources, generated = system_packages(a.appdir)
    referenced = set()
    for (source, version), entry in sources:
        refs, names = [], set()
        for path in sorted(entry['copyright']):
            text = read(path)
            refs.append(keep(text))
            found, common = debian_licences(text)
            names |= found
            referenced |= common
        licence = ', '.join(sorted(names)) if names else 'see text'
        if not entry['copyright']:
            licence = 'NONE DECLARED'
        component(source, version, licence, refs,
                  f"\n  Packages: {', '.join(sorted(entry['packages']))}\n  Files: {', '.join(sorted(os.path.basename(f) for f in entry['files']))}")
        families = {family(n) for n in names} - {None}
        note(f'{source} {version}', licence, families)
        if families & WANTS_SOURCE:
            offered.append(f'{source} {version}')
    for name in sorted(referenced):
        path = f'/usr/share/common-licenses/{name}'
        if os.path.exists(path):
            body.append(f'Referenced licence text {name}: [{keep(read(path))}]')
    if generated:
        body.extend(['', 'Generated while building, from the packages above: ' + ', '.join(generated)])

    head = ['Third-party notices for Foundry Studio', '',
            'This file is generated from the contents of this build. References like [T3] point to the',
            'licence texts at the end.', '', 'Licences that forbid redistribution or are missing', '-' * 50]
    head += forbidden or ['None among the licences declared by the parts listed below.']
    if without_text:
        head += ['', 'Declared, but without a text in this file:'] + without_text
    if unread:
        head += ['', 'Terms only in the text given below, which nobody has checked:', '  ' + '; '.join(unread)]
    head += ['', 'What this does not cover: the licences are those the packages declare or ship as files; no',
             'source file was read. Code copied into a package without a licence file of its own, and what',
             'the AppImage runtime, AppRun and prebuilt objects inside packages contain beyond what is',
             'named below, has not been examined.']
    if foundry:
        head += ["The crates in Foundry's programs are listed from their source, not found in the programs."]
    head += ['', 'Licences that put conditions on redistribution (beyond keeping the notice)', '-' * 74]
    for f in sorted(conditioned):
        head += [f'{f}: {CONDITIONS[f]}.', '  ' + '; '.join(dict.fromkeys(conditioned[f]))]
    head += ['', 'For Ubuntu packages the list is what their copyright file names anywhere in the source package;',
             'a GPL entry there often covers only build scripts or tools that are not shipped.',
             'solc (GPL-3.0) is not included: Forge downloads it when a project needs it.']

    tail = ['', 'Licence texts', '=============']
    for label, text in texts.values():
        tail += ['', f'---- [{label}] ' + '-' * 60, text]

    out = os.path.join(a.appdir, 'usr/share/doc/foundry-studio')
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, 'THIRD-PARTY-NOTICES.txt'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(head + body + tail) + '\n')
    if a.sources:
        with open(a.sources, 'w') as f:
            f.write('\n'.join(dict.fromkeys(offered)) + '\n')
    print(f'licenses.py: {len(texts)} licence texts, {len(sources)} Ubuntu source packages, {len(forbidden) + len(without_text)} without a usable licence, {len(unread)} not classified')


if __name__ == '__main__':
    main()
