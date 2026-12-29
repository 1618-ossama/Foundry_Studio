#!/usr/bin/env python3
"""What `cargo metadata` knows about the crates that end up in a program, with their licence texts.

licenses.py uses it for the application. The Containerfile runs it on the source of the bundled Foundry,
so that only the result reaches the build image:
    crates.py --source <dir> --metadata <file> --out <file> --commit <sha> <binary package>...
"""
import argparse, json, os, re

NAMES = re.compile(r'^(licen[cs]e|copying|notice|unlicense|copyright|thirdpartynotices)', re.I)
# A file called like a licence but written in a programming language is not one.
CODE = re.compile(r'\.(rs|c|cc|cpp|h|hpp|py|sh|pl|js|ts|go|json|toml|ya?ml|cmake|m4|in|am|s|asm|sol|snap|html)$', re.I)
# Folders whose content is not compiled into anything.
NOT_SHIPPED = re.compile(r'^(\..*|tests?|testing|testdata|test[-_].*|examples?|bench(es|marks?)?|fuzz|docs?|target|node_modules)$', re.I)


def read(path):
    with open(path, encoding='utf-8', errors='replace') as f:
        return f.read()


def normalised(text):
    return '\n'.join(line.rstrip() for line in text.replace('\r\n', '\n').split('\n')).strip('\n')


def top_files(directory):
    for name in sorted(os.listdir(directory)):
        path = os.path.join(directory, name)
        if not NAMES.match(name) or CODE.search(name):
            continue
        if os.path.isfile(path):
            yield path
        elif os.path.isdir(path):
            yield from (p for p in (os.path.join(path, n) for n in sorted(os.listdir(path))) if os.path.isfile(p))


def licence_files(directory):
    """[(part, text)]. The part is '' for the package's own files, else the folder of the code it vendors."""
    found, seen = [], set()

    def add(part, path):
        text = normalised(read(path))
        if text and text not in seen:
            seen.add(text)
            found.append((part, text))

    for path in top_files(directory):
        add('', path)
    for folder, dirs, _ in os.walk(directory):
        dirs[:] = sorted(d for d in dirs if not NOT_SHIPPED.match(d) and not NAMES.match(d))
        if folder != directory:
            for path in top_files(folder):
                add(os.path.relpath(folder, directory), path)
    return found


def inherited_files(directory, root):
    """A crate inside a repository often leaves the licence at the repository's root."""
    while directory != root and directory != os.path.dirname(directory):
        directory = os.path.dirname(directory)
        found = [('', normalised(read(p))) for p in top_files(directory)]
        if found:
            return found
    return []


def repository_root(directory):
    while directory != os.path.dirname(directory) and not os.path.exists(os.path.join(directory, '.git')):
        directory = os.path.dirname(directory)
    return directory


def shipped(meta, roots):
    """The packages reachable from `roots` through normal dependencies, the roots included."""
    packages = {p['id']: p for p in meta['packages']}
    nodes = {n['id']: n for n in meta['resolve']['nodes']}
    members = set(meta['workspace_members'])
    todo = [i for i in members if packages[i]['name'] in roots]
    if len(todo) != len(roots):
        raise SystemExit(f'crates.py: not every one of {sorted(roots)} is in this workspace')
    seen = set()
    while todo:
        current = todo.pop()
        if current not in seen:
            seen.add(current)
            todo += [d['pkg'] for d in nodes[current]['deps'] if any(k['kind'] is None for k in d['dep_kinds'])]
    return sorted((packages[i] for i in seen), key=lambda p: (p['name'], p['version']))


def lock_checksums(lock):
    checksums = {}
    for block in read(lock).split('[[package]]'):
        fields = dict(re.findall(r'^(name|version|checksum) = "([^"]*)"$', block, re.M))
        if 'checksum' in fields:
            checksums[fields['name'], fields['version']] = fields['checksum']
    return checksums


def describe(package, members_root=None):
    """`members_root` is the source tree of the workspace, for packages that are its members."""
    directory = os.path.dirname(package['manifest_path'])
    files = licence_files(directory)
    source = package['source'] or ''
    if not any(part == '' for part, _ in files):
        if source.startswith('git+'):
            files += inherited_files(directory, repository_root(directory))
        elif not source and members_root:
            files += inherited_files(directory, members_root)
    licence = package['license'] or ('see text' if package['license_file'] else 'NONE DECLARED')
    return {'name': package['name'], 'version': package['version'], 'licence': licence,
            'authors': ', '.join(package['authors']), 'files': files, 'source': source}


def download(package, checksums):
    """(sha256 or '-', file name, URL) of the source of one crate."""
    name, version, source = package['name'], package['version'], package['source']
    if source.startswith('registry+'):
        file = f'{name}-{version}.crate'
        return checksums[name, version], file, f'https://static.crates.io/crates/{name}/{file}'
    git = re.match(r'git\+(https://github\.com/[^?#]+?)(?:\.git)?(?:\?[^#]*)?#([0-9a-f]{40})$', source)
    if git:
        url, commit = git.groups()
        return '-', f'{url.rsplit("/", 1)[1]}-{commit}.tar.gz', f'{url}/archive/{commit}.tar.gz'
    return None


def vendored_version(package):
    """The version of libusb inside libusb1-sys."""
    header = os.path.join(os.path.dirname(package['manifest_path']), 'libusb/libusb/version.h')
    if not os.path.isfile(header):
        return None
    parts = dict(re.findall(r'#define LIBUSB_(MAJOR|MINOR|MICRO)\s+(\d+)', read(header)))
    return '.'.join(parts[k] for k in ('MAJOR', 'MINOR', 'MICRO'))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--source', required=True)
    parser.add_argument('--metadata', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--version', required=True)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--sha256', required=True, help='of the archive of that commit')
    parser.add_argument('binaries', nargs='+')
    a = parser.parse_args()

    checksums = lock_checksums(os.path.join(a.source, 'Cargo.lock'))
    meta = json.loads(read(a.metadata))
    packages, libusb = [], None
    for package in shipped(meta, set(a.binaries)):
        entry = describe(package, os.path.abspath(a.source))
        if package['source']:
            entry['download'] = download(package, checksums)
        entry['member'] = not package['source']
        if package['name'] == 'libusb1-sys':
            users = [b for b in a.binaries if any(p['id'] == package['id'] for p in shipped(meta, {b}))]
            libusb = {'version': vendored_version(package), 'crate': package['version'], 'binaries': users}
        packages.append(entry)
    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump({'version': a.version, 'commit': a.commit, 'sha256': a.sha256, 'libusb': libusb, 'packages': packages}, f, sort_keys=True)
    print(f'crates.py: {len(packages)} packages, libusb {libusb}')


if __name__ == '__main__':
    main()
