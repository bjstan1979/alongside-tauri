#!/usr/bin/env python3
"""Build-only downloader: pinned official Windows Python + tvly wheels. No pip on target."""
import hashlib, json, pathlib, shutil, urllib.request, zipfile
ROOT = pathlib.Path(__file__).resolve().parent.parent
lock = json.loads((ROOT / 'search-tools/windows-runtime.lock.json').read_text())
cache = ROOT / '.search-runtime/cache'
out = ROOT / '.search-runtime/win32-x64'
cache.mkdir(parents=True, exist_ok=True)
def archive(item):
    target = cache / item['file']
    if not target.exists():
        with urllib.request.urlopen(item['url'], timeout=120) as r:
            target.write_bytes(r.read())
    if hashlib.sha256(target.read_bytes()).hexdigest() != item['sha256']:
        raise RuntimeError('Checksum mismatch: ' + item['file'])
    return target
archives = [(i, archive(i)) for i in [lock['python']] + lock['wheels']]
if out.exists(): shutil.rmtree(out)
out.mkdir(parents=True)
for item, file in archives:
    target = out if item == lock['python'] else out / 'Lib/site-packages'
    with zipfile.ZipFile(file) as z: z.extractall(target)
(out / 'python313._pth').write_text('python313.zip\n.\nLib/site-packages\nimport site\n')
(out / 'tvly.py').write_text('from tavily_cli.cli import main\nif __name__ == "__main__":\n    main()\n')
manifest = {str(p.relative_to(out)).replace('\\','/'): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(out.rglob('*')) if p.is_file()}
(out / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
print('Bundled Windows tvly runtime:', len(manifest), 'verified files')
