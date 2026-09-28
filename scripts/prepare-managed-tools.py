#!/usr/bin/env python3
"""Prepare official CLI payloads; never copy host credentials or a Linux virtualenv."""
import pathlib,json,hashlib,urllib.request,zipfile,shutil
ROOT=pathlib.Path(__file__).resolve().parent.parent
lock=json.loads((ROOT/'search-tools/managed-tools.lock.json').read_text())
cache=ROOT/'.search-runtime/cache';cache.mkdir(parents=True,exist_ok=True)
out=ROOT/'.search-runtime/tool-packages';out.mkdir(parents=True,exist_ok=True)
def download(i):
 p=cache/i['file']
 if not p.exists():
  with urllib.request.urlopen(i['url'],timeout=120) as r:p.write_bytes(r.read())
 if hashlib.sha256(p.read_bytes()).hexdigest()!=i['sha256']:raise RuntimeError('Checksum mismatch: '+i['file'])
 return p
archives=[download(i) for i in lock['rdt_wheels']];zhihu=download(lock['zhihu'])
for name in ['rdt','zhihu-cli']:
 d=out/name
 if d.exists():shutil.rmtree(d)
 d.mkdir()
rdt=out/'rdt'
for a in archives:
 with zipfile.ZipFile(a) as z:z.extractall(rdt/'vendor')
(rdt/'rdt.py').write_text('from rdt_cli.cli import cli\nif __name__ == "__main__":\n    cli()\n')
(rdt/'alongside-tool.json').write_text(json.dumps(dict(version=1,name='rdt · Reddit',runtime='python',entry='rdt.py',args=[],auth='rdt',description='Reddit CLI。先在命令工具中导入 Cookie 并验证；用 --help 查看搜索、阅读等命令。'),ensure_ascii=False,indent=2)+'\n')
with zipfile.ZipFile(zhihu) as z:
 for f in z.namelist():
  if f.endswith('zhihu-cli.exe'):(out/'zhihu-cli/zhihu-cli.exe').write_bytes(z.read(f))
  elif pathlib.PurePosixPath(f).name.lower().startswith(('license','notice','readme')):(out/'zhihu-cli'/pathlib.PurePosixPath(f).name).write_bytes(z.read(f))
(out/'zhihu-cli/alongside-tool.json').write_text(json.dumps(dict(version=1,name='zhihu-cli · 知乎',runtime='native',entry='zhihu-cli.exe',args=[],auth='zhihu',description='知乎官方 CLI。先配置 Access Secret 并验证；用 --help 查看搜索、热榜、本人内容等命令。'),ensure_ascii=False,indent=2)+'\n')
manifest={str(p.relative_to(out)).replace('\\','/'):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(out.rglob('*')) if p.is_file() and p.name!='manifest.json'}
(out/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n');print('Prepared',len(manifest),'managed CLI files')
