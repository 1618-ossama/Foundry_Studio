#!/usr/bin/env python3
"""Assembles, signs and verifies type 2 AppImages, deterministically.

  pack    AppDir + pinned runtime -> AppImage (and .zsync when update information is given)
  sign    embed a GPG signature; the key stays in the caller's keyring (GPG_KEY_ID)
  verify  check the embedded signature against the caller's keyring

The sections follow https://github.com/AppImage/AppImageSpec and match appimagetool.
"""
import argparse, hashlib, os, shutil, struct, subprocess, sys, tempfile

SIGNATURE_SECTIONS = ('.sha256_sig', '.sig_key')


def die(message):
    sys.exit(f'appimage.py: {message}')


def sections(data):
    """name -> (offset, size) from the runtime's ELF64 section table."""
    if data[:6] != b'\x7fELF\x02\x01':
        die('not a 64-bit little-endian ELF file')
    shoff, = struct.unpack_from('<Q', data, 0x28)
    entsize, count, strndx = struct.unpack_from('<HHH', data, 0x3a)
    header = lambda i: struct.unpack_from('<IIQQQQ', data, shoff + i * entsize)
    names = header(strndx)[4]
    found = {}
    for i in range(count):
        name, _, _, _, offset, size = header(i)
        start = names + name
        found[bytes(data[start:data.index(0, start)]).decode()] = (offset, size)
    return found


def put(data, name, value):
    offset, size = sections(data).get(name) or die(f'the runtime has no {name} section')
    if len(value) > size:
        die(f'{len(value)} bytes do not fit into {name} ({size} bytes)')
    data[offset:offset + size] = value.ljust(size, b'\0')


def blanked(data, names):
    copy = bytearray(data)
    for name in names:
        put(copy, name, b'')
    return copy


def epoch():
    return int(os.environ.get('SOURCE_DATE_EPOCH') or 1767225600)


def zsync(path):
    """zsyncmake records the file's modification time, so pin that first."""
    os.utime(path, (epoch(), epoch()))
    name = os.path.basename(path)
    subprocess.run(['zsyncmake', '-u', name, '-f', name, '-o', name + '.zsync', name], check=True,
                   cwd=os.path.dirname(path) or '.', env={**os.environ, 'TZ': 'UTC', 'LC_ALL': 'C'},
                   stdout=subprocess.DEVNULL)


def normalise(appdir):
    """Permissions must not depend on the umask of whoever checked the sources out."""
    for root, _, files in os.walk(appdir):
        os.chmod(root, 0o755)
        for name in files:
            path = os.path.join(root, name)
            if not os.path.islink(path):
                os.chmod(path, 0o755 if os.stat(path).st_mode & 0o111 else 0o644)


def pack(a):
    out = os.path.abspath(a.out)
    normalise(a.appdir)
    with open(a.runtime, 'rb') as f:
        runtime = f.read()
    with tempfile.TemporaryDirectory() as tmp:
        image = os.path.join(tmp, 'fs.squashfs')
        env = {k: v for k, v in os.environ.items() if k != 'SOURCE_DATE_EPOCH'}  # conflicts with the flags
        subprocess.run(['mksquashfs', a.appdir, image, '-root-owned', '-noappend', '-no-xattrs', '-no-progress',
                        '-comp', 'zstd', '-mkfs-time', str(epoch()), '-all-time', str(epoch())],
                       check=True, env=env, stdout=subprocess.DEVNULL)
        with open(image, 'rb') as f:
            data = bytearray(runtime + f.read())
    # The update information is covered by both digests, so it goes in first. "{file}" is this file's name.
    update = a.update_information.replace('{file}', os.path.basename(out))
    if update:
        put(data, '.upd_info', update.encode())
    digest = blanked(data, ('.digest_md5', *SIGNATURE_SECTIONS))
    digest.extend(bytes(-len(digest) % 4096))
    put(data, '.digest_md5', hashlib.md5(digest).digest())
    if os.path.exists(out + '.zsync'):
        os.remove(out + '.zsync')
    with open(out, 'wb') as f:
        f.write(data)
    os.chmod(out, 0o755)
    os.utime(out, (epoch(), epoch()))
    if update:
        zsync(out)


def gpg(*args, **kwargs):
    return subprocess.run(['gpg', '--batch', '--yes', *args], capture_output=True, **kwargs)


def sign(a):
    key = os.environ.get('GPG_KEY_ID') or die('set GPG_KEY_ID to the signing key in your GnuPG keyring')
    with open(a.file, 'rb') as f:
        data = blanked(bytearray(f.read()), SIGNATURE_SECTIONS)
    # The signed text is the hex SHA-256 of the file with both signature sections empty.
    digest = hashlib.sha256(data).hexdigest().encode()
    passphrase = os.environ.get('GPG_PASSPHRASE')
    extra, fds = [], ()
    if passphrase:
        read, write = os.pipe()
        os.write(write, passphrase.encode() + b'\n')
        os.close(write)
        extra, fds = ['--pinentry-mode', 'loopback', '--passphrase-fd', str(read)], (read,)
    with tempfile.TemporaryDirectory() as tmp:
        text = os.path.join(tmp, 'digest')
        with open(text, 'wb') as f:
            f.write(digest)
        r = gpg(*extra, '--local-user', key, '--armor', '--textmode', '--detach-sign', '--output', text + '.asc', text, pass_fds=fds)
        if r.returncode:
            die(f'gpg could not sign: {r.stderr.decode().strip()}')
        with open(text + '.asc', 'rb') as f:
            put(data, '.sha256_sig', f.read())
    exported = gpg('--armor', '--export-options', 'export-minimal', '--export', key)
    put(data, '.sig_key', exported.stdout or die('gpg exported no public key'))
    with open(a.file, 'r+b') as f:
        f.write(data)
    if os.path.exists(a.file + '.zsync'):  # it describes the unsigned bytes
        if shutil.which('zsyncmake'):
            zsync(a.file)
        else:
            os.remove(a.file + '.zsync')
            print('zsyncmake is not installed: removed the outdated .zsync file', file=sys.stderr)


def verify(a):
    with open(a.file, 'rb') as f:
        data = bytearray(f.read())
    offset, size = sections(data)['.sha256_sig']
    signature = bytes(data[offset:offset + size]).rstrip(b'\0')
    if not signature:
        die('the file is not signed')
    with tempfile.TemporaryDirectory() as tmp:
        with open(os.path.join(tmp, 'sig.asc'), 'wb') as f:
            f.write(signature)
        with open(os.path.join(tmp, 'digest'), 'wb') as f:
            f.write(hashlib.sha256(blanked(data, SIGNATURE_SECTIONS)).hexdigest().encode())
        # Against the caller's keyring: the key embedded in the file proves nothing by itself.
        r = gpg('--status-fd', '1', '--verify', os.path.join(tmp, 'sig.asc'), os.path.join(tmp, 'digest'))
    valid = [line.split()[2] for line in r.stdout.decode().splitlines() if line.startswith('[GNUPG:] VALIDSIG')]
    if r.returncode or not valid:
        die(f'bad signature: {r.stderr.decode().strip()}')
    print(f'Good signature from {valid[0]}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(required=True)
    p = commands.add_parser('pack')
    p.add_argument('--appdir', required=True)
    p.add_argument('--runtime', required=True)
    p.add_argument('--out', required=True)
    p.add_argument('--update-information', default='')
    p.set_defaults(run=pack)
    for name, run in (('sign', sign), ('verify', verify)):
        p = commands.add_parser(name)
        p.add_argument('file')
        p.set_defaults(run=run)
    args = parser.parse_args()
    args.run(args)
