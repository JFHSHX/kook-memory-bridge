"""Build a source ZIP from exactly one commit. Only Git-tracked files can enter it."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import stat
import subprocess
import zipfile

root = Path(__file__).resolve().parents[1]
prefix = 'kook-memory-bridge/'


def git(*args):
    return subprocess.check_output(['git', *args], cwd=root).decode().strip()


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def build(output, tag, extract):
    commit = git('rev-parse', 'HEAD')
    version = json.loads(git('show', commit + ':package.json'))['version']
    check(re.fullmatch(r'\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?', version), 'Invalid version')
    check(not tag or tag == 'v' + version, 'Tag and package version differ')
    output.mkdir(parents=True, exist_ok=True)
    target = output / ('kook-memory-bridge-' + version + '.zip')
    digest_file = target.with_suffix('.zip.sha256')
    check(not target.exists() and not digest_file.exists(), 'Choose a new output directory')
    forbidden = re.compile(
        r'(^|/)(\.env(\..*)?|node_modules|recovery|dsh-outbox|dsh-scan\.lock|'
        r'dsh-(watch-state|events)\.json(\..*)?|dsh\.pause(\..*)?|autosave\.pending(\..*)?|codex-outbox|codex-events\.json|codex\.lock|device\.id|studio-admin\.token|[^/]*\.private\.json|'
        r'(index|diag)\.jsonl|(state|config|vectors|retrieval-hints|local-keywords)\.json|'
        r'[^/]*\.(kmb|pem|key|p12|zip))(/|$)', re.I)
    for name in git('ls-tree', '-r', '--name-only', '-z', commit).split('\0'):
        check(not forbidden.search(name), 'Private or generated file in commit: ' + name)
    # Validate before publishing any bytes under the final filename.
    data = subprocess.check_output(['git', 'archive', '--format=zip', '--prefix=' + prefix, commit], cwd=root)
    from io import BytesIO
    with zipfile.ZipFile(BytesIO(data)) as archive:
        check(archive.comment.decode() == commit and archive.testzip() is None, 'Commit or ZIP integrity mismatch')
        for entry in archive.infolist():
            check(entry.filename.startswith(prefix) and '..' not in Path(entry.filename).parts
                  and not stat.S_ISLNK(entry.external_attr >> 16), 'Unsafe path in ZIP')
        for name in ['package.json', 'plugin/package.json']:
            check(json.loads(archive.read(prefix + name))['version'] == version, 'Package versions differ')
        if extract:
            extract.mkdir(parents=True, exist_ok=False)
            archive.extractall(extract)
    with target.open('xb') as f:
        f.write(data)
    digest = hashlib.sha256(data).hexdigest()
    with digest_file.open('x', encoding='ascii') as f:
        f.write(f'{digest}  {target.name}\n')
    check(hashlib.sha256(target.read_bytes()).hexdigest() == digest, 'SHA256 mismatch')
    print(commit, target.name, digest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--tag')
    parser.add_argument('--extract', type=Path)
    args = parser.parse_args()
    build(args.output, args.tag, args.extract)
