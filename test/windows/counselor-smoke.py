"""Run only against our isolated Windows WebView2 test instance."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import shutil
import time
import urllib.request
import websocket
import threading
from http.server import HTTPServer, BaseHTTPRequestHandler

calls = []
class MockModel(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        if self.path=='/v1/models':
            self.wfile.write(b'{"data":[{"id":"fixture"},{"id":"embedding-test"}]}')
        else:
            self.wfile.write(b'{"models":[]}')
    def do_POST(self):
        assert self.path == '/v1/chat/completions'
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        assert payload['model'] == 'fixture'
        calls.append(payload['messages'][1]['content'])
        reply = json.dumps(dict(note='模拟整理', summary='摘要',follow='跟进')) if len(calls)==1 else '模拟反思'
        if '独立回顾跨次会谈' in payload['messages'][0]['content']:
            reply = json.dumps(dict(decision='可对照',items=[dict(id='S1L1',why='首条记录'),dict(id='S2L1',why='后续补充')],
                idea='仅作对照',reason='有两次记录',alternative='可能场景不同',question='当时有什么不同？'))
        if 'correctedBy' in payload['messages'][0]['content']:
            reply = json.dumps(dict(items=[dict(id='S1L1',side='待核实',why='没有提及代班')],
                decision='材料不足',idea='',reason='未提及代班',alternative='',question='当时发生了什么？',refs=[]))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({'choices':[{'message':{'content':reply}}]}).encode())



def wait_for(check, proc):
    for _ in range(120):
        if proc.poll() is not None:
            raise RuntimeError(f"desktop exited {proc.returncode}")
        try:
            result = check()
            if result:
                return result
        except (OSError, IndexError, StopIteration):
            pass
        time.sleep(.1)
    raise TimeoutError(check)


def run(exe, profile, first):
    port_file = profile / 'EBWebView' / 'DevToolsActivePort'
    port_file.unlink(missing_ok=True)
    env = dict(os.environ, ALONGSIDE_COUNSELOR_SMOKE='1', WEBVIEW2_USER_DATA_FOLDER=str(profile),
               WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=0')
    # Exercise the native local-file launch path, not a WSL network share.
    local = profile / Path(exe).name
    if not local.exists():
        shutil.copyfile(exe, local)
    assert local.read_bytes() == Path(exe).read_bytes()
    proc = subprocess.Popen([str(local)], env=env, cwd=profile)
    ws = None
    try:
        port = wait_for(lambda: port_file.read_text().splitlines()[0], proc)
        def page():
            with urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list',timeout=2) as response:
                return next(t for t in json.load(response) if t['type']=='page' and 'tauri.localhost' in t['url'])
        target = wait_for(page, proc)
        ws = websocket.create_connection(target['webSocketDebuggerUrl'], suppress_origin=True, timeout=5)
        def js(expr):
            ws.send(json.dumps({'id':1,'method':'Runtime.evaluate','params':dict(
                expression=expr,returnByValue=True,userGesture=True,awaitPromise=True)}))
            while True:
                msg=json.loads(ws.recv())
                if msg.get('id')==1:
                    result=msg['result']
                    if 'exceptionDetails' in result:
                        raise RuntimeError(result['exceptionDetails']['text'])
                    return result['result'].get('value')
        wait_for(lambda:js("!!document.querySelector('#try')"),proc)
        if first:
            assert not js("!!document.querySelector('#pass')")
            js("document.querySelector('#try').click();document.querySelector('#sortQuick').click()")
            assert js("!!document.querySelector('#ask') && !!document.querySelector('#recap')")
            assert '我以为' in js("document.querySelector('#summary').value")
            assert '等待回复' in js("document.querySelector('#follow').value")
            js("document.querySelector('#lock').click()")
            wait_for(lambda:js("!!document.querySelector('.welcome')"),proc)
            assert not (profile/'private'/'records.enc').exists()
            js("document.querySelector('#private').click()")
            print('PASS first-run example without password or saved records')
        wait_for(lambda:js("document.querySelector('#private')?.classList.contains('selected')"),proc)
        assert js("document.querySelector('form.gate small').textContent").endswith(Path(exe).stem.split('-')[-1])
        assert js("!!document.querySelector('#repeat')") == first
        js("""document.querySelectorAll('input[type=password]').forEach(x=>x.value='test-password-01');
              document.querySelector('form button.primary').click()""")
        wait_for(lambda:js("!!document.querySelector('.rail')"),proc)
        if first:
            js("""document.querySelector('#caseName').value='小林';
                  document.querySelector('.rail form button').click();
                  document.querySelector('#note').value='Windows 虚构会谈';
                  document.querySelector('#note').dispatchEvent(new Event('input'))""")
            wait_for(lambda: js("document.querySelector('#status').textContent==='已加密保存'"),proc)
        if not first and js("!!document.querySelector('[data-session=\"1\"]')"):
            js("document.querySelector('[data-session=\"0\"]').click()")
        assert js("document.querySelector('#note').value")=='Windows 虚构会谈'
        if first:
            assert js("document.querySelector('#currentName').textContent")=='小林'
            js("""document.querySelector('#rename').click();
                  document.querySelector('#renameInput').value='小林（周三）';
                  document.querySelector('#renamePanel button').click()""")
        assert js("document.querySelector('#currentName').textContent")=='小林（周三）'
        if first:
            js("document.querySelector('#models').click()")
            wait_for(lambda:js("!document.querySelector('#rescan').disabled"),proc)
            if server.server_port not in (1234,11434,1337,5001):
                js(f"document.querySelector('#port').value='{server.server_port}';document.querySelector('#rescan').click()")
                wait_for(lambda:js("!document.querySelector('#rescan').disabled"),proc)
            assert js("""[...document.querySelector('#available').options].some(o=>o.text.startsWith('fixture '))""")
            assert not js("""document.querySelector('#available').textContent.includes('embedding-test')""")
            assert not calls
            js("""const list=document.querySelector('#available');
                list.selectedIndex=[...list.options].findIndex(o=>o.text.startsWith('fixture '));
                document.querySelector('#useLocal').click()""")
            print('PASS model discovery, confirmation, no generation before approval')
            for i, sample in enumerate(['速记选段','反思选段']):
                tab,field,button=('个人反思','reflection','ask') if i else ('会谈','quick','finishQuick')
                js(f"""document.querySelector('[data-tab="{tab}"]').click();
                       document.querySelector('#{field}').value='{sample}';
                       document.querySelector('#{field}').dispatchEvent(new Event('input'));
                       document.querySelector('#{button}').click()""")
                wait_for(lambda:js("!!document.querySelector('#sendMaterial')"),proc)
                assert js("document.querySelector('#material').value")==sample
                js("document.querySelector('#sendMaterial').click()")
                wait_for(lambda:js("!!document.querySelector('#proposal textarea')" if not i else "document.querySelector('#dialogue').textContent.includes('模拟反思')"),proc)
                print(js("document.querySelector('#progress').textContent"))
                if not i:
                    assert js("document.querySelector('#proposal textarea')?.value")=='模拟整理'
                    assert js("document.querySelector('#note').value")=='Windows 虚构会谈'
                    js("document.querySelector('#accept').click()")
                    assert js("document.querySelector('#summary').value")=='摘要'
                    assert js("document.querySelector('#follow').value")=='跟进'
                    js("document.querySelector('#undoDraft').click()")
                    assert js("document.querySelector('#note').value")=='Windows 虚构会谈'
                else:
                    assert '模拟反思' in js("document.querySelector('#dialogue').innerText")
            assert calls==['速记选段','反思选段']
            js("""document.querySelector('[data-tab="概念化"]').click();
                  document.querySelector('#idea').value='从不拒绝代班';
                  document.querySelector('#idea').dispatchEvent(new Event('input'));
                  document.querySelector('#findCounterAI').click()""")
            wait_for(lambda:js("!!document.querySelector('#material')"),proc)
            assert '反思选段' not in js("document.querySelector('#material').value")
            assert len(calls)==2
            js("document.querySelector('#sendMaterial').click()")
            wait_for(lambda:js("!!document.querySelector('.review-result')"),proc)
            assert '材料不足' in js("document.querySelector('.review-result').innerText")
            assert js("document.querySelector('#idea').value")=='从不拒绝代班'
            assert js("!document.querySelector('#adoptReview')")
            assert 'Windows 虚构会谈' in calls[-1] and '反思选段' not in calls[-1]
            print('PASS case review, insufficient material, no automatic edit')
            if Path(exe).stem.endswith(('1.0.0','1.0.1')):
                js("""document.querySelector('#new').click();
                     document.querySelector('#note').value='后续虚构材料';
                     document.querySelector('#note').dispatchEvent(new Event('input'));
                     document.querySelector('[data-tab="概念化"]').click();
                     document.querySelector('#trajectory').click()""")
                wait_for(lambda:js("!!document.querySelector('#sendMaterial')"),proc)
                assert '从不拒绝代班' not in js("document.querySelector('#material').value")
                js("document.querySelector('#sendMaterial').click()")
                wait_for(lambda:js("!!document.querySelector('#adoptReview')"),proc)
                assert '可能场景不同' in js("document.querySelector('#counterHits').innerText")
                js("""document.querySelector('[data-session="0"]').click();
                     document.querySelector('[data-tab="概念化"]').click()""")
                print('PASS independent comparison with two sources')
            if Path(exe).stem.endswith('1.0.1'):
                js("""document.querySelector('[data-tab="记录"]').click();
                      document.querySelector('#startRecall').click();
                      document.querySelector('#recallAnswer').value='虚构开场原文';
                      document.querySelector('#recallAnswer').dispatchEvent(new Event('input'));
                      document.querySelector('#recallAskAI').click()""")
                wait_for(lambda:js("!!document.querySelector('#sendMaterial')"),proc)
                js("document.querySelector('#sendMaterial').click()")
                wait_for(lambda:js("!!document.querySelector('[data-edit-recall]')"),proc)
                js("""document.querySelector('#recallAnswer').value='未写完的回答';
                      document.querySelector('#recallAnswer').dispatchEvent(new Event('input'))""")
                print('PASS recall response')
            js("""document.querySelector('[data-tab="个人反思"]').click()""")
            js("""document.querySelector('#models').click();
                document.querySelector('[data-method=api]').click();
                const files=new DataTransfer();
                files.items.add(new File(['服务地址：https://fixture.invalid/v1\\n密钥：test-fixture-123\\n模型：fixture'], 'demo.md'));
                const md=document.querySelector('#importMd');md.files=files.files;md.dispatchEvent(new Event('change'))""")
            wait_for(lambda:js("!!document.querySelector('#useApi')"),proc)
            assert not js("document.body.innerText.includes('test-fixture-123')")
            js("document.querySelector('#useApi').click()")
            wait_for(lambda:js("!document.querySelector('#modelDialog')"),proc)
            assert js("document.querySelector('#models').textContent.includes('外部服务')")
            js("""document.querySelector('#models').click();document.querySelector('[data-method=chatgpt]').click()""")
            wait_for(lambda:js("!document.querySelector('#login').disabled"),proc)
            assert not js("document.body.innerText.includes('回调')")
            js("document.querySelector('#dismiss').click()")
            print('PASS native Markdown import and ChatGPT sign-in entry')
            js("""document.querySelector('[data-tab="概念化"]').click();
                  document.querySelector('#idea').value='假设测试';
                  document.querySelector('#reason').value='原因测试';
                  for (const id of ['idea','reason']) document.getElementById(id).dispatchEvent(new Event('input'));
                  document.querySelector('#publish').click()""")
        else:
            assert js("document.querySelector('#follow').value")=='退出前最后一次输入'
            assert js("""window.__TAURI__.core.invoke('private_read').then(({raw})=>window.__TAURI__.core.invoke('private_write',{raw,revision:'stale',recover:false}).then(()=>false,()=>true))""")
            print('PASS last edit and stale revision refusal')
            if Path(exe).stem.endswith('1.0.1') and '--upgrade-from' not in sys.argv:
                js("document.querySelector('#startRecall').click()")
                assert js("document.querySelector('[data-edit-recall]').value")=='虚构开场原文'
                assert js("document.querySelector('.recall-q').textContent")=='模拟反思'
                assert js("document.querySelector('#recallAnswer').value")=='未写完的回答'
                print('PASS recall answer, model question and unfinished reply after restart')
            js("""document.querySelector('[data-tab="概念化"]').click()""")
            assert '假设测试' in js("document.querySelector('#body').innerText")
            js("""document.querySelector('[data-tab="个人反思"]').click()""")
            assert '模拟反思' in js("document.querySelector('#dialogue').innerText")
            js("""document.querySelector('[data-tab="记录"]').click();
                  document.querySelector('#finish').click();
                  document.querySelector('#note').value='Windows 第二版';
                  document.querySelector('#note').dispatchEvent(new Event('input'));
                  document.querySelector('#finish').click();
                  document.querySelector('#history').click();
                  document.querySelector('[data-restore="1"]').click()""")
            assert js("document.querySelector('#note').value")=='Windows 虚构会谈'
            assert js("!document.querySelector('#note').readOnly && !!document.querySelector('#askNote') && !!document.querySelector('#ask')")
            print('PASS editable checkpoints and rollback with both AI buttons')
            js("""document.querySelector('#new').click();
                  document.querySelector('[data-tab="主题回顾"]').click();
                  document.querySelector('#terms').value='虚构会谈';
                  document.querySelector('#terms').dispatchEvent(new Event('input'))""")
            assert 'Windows 虚构会谈' in js("document.querySelector('#hits').innerText")
            js("""document.querySelector('#hits button').click();
                  document.querySelector('[data-tab="督导准备"]').click();
                  document.querySelector('[name=meeting]').click();
                  document.querySelector('[name=part][value=note]').click();
                  document.querySelector('#prepare').click();
                  document.querySelector('#adopt').click()""")
            assert js("document.querySelector('#packet').value")=='第 1 次会谈\n会谈记录\nWindows 虚构会谈'
            assert not js("document.querySelector('#export').disabled")
            print('PASS review and supervision, reflection excluded')
            from pywinauto import Desktop
            dest=profile / "verified-backup.json"
            js("document.querySelector('#backup').click()")
            dialog=Desktop(backend="win32").window(process=proc.pid,class_name="#32770")
            dialog.wait('visible',timeout=100)
            dialog.child_window(class_name="Edit",found_index=0).set_edit_text(str(dest))
            dialog.child_window(control_id=1).click()
            wait_for(lambda: dest.is_file() and js("document.querySelector('#status').textContent.includes('回读校验')"),proc)
            assert json.loads(dest.read_text())['format']=='counselor-private-v1'
            print('PASS Windows backup dialog, write and verification')
        if first:
            js("""document.querySelector('[data-tab="记录"]').click();
                  document.querySelector('#follow').value='退出前最后一次输入';
                  document.querySelector('#follow').dispatchEvent(new Event('input'));
                  window.closeWorkspace();true""")
            proc.wait(7)
            assert proc.returncode==0
            print('PASS exit during pending write')
            return
        js("document.querySelector('#lock').click()")
        wait_for(lambda:js("!!document.querySelector('#pass')"),proc)
        raw=(profile/'private'/'records.enc').read_text()
        assert 'counselor-private-v1' in raw and '小林' not in raw and 'REF-SYNTHETIC' not in raw
        assert js('localStorage.getItem("alongside.counselor.v1")') is None
        backup = json.dumps(dest.read_text())
        js(f"""document.querySelector('#pass').value='test-password-01';
            const dt = new DataTransfer();
            dt.items.add(new File([{backup}],"restore.json"));
            document.querySelector('#file').files=dt.files;
            document.querySelector('#restoreText').value='恢复';
            document.querySelector('#restore').click()""")
        wait_for(lambda: js("!!document.querySelector('#applyRecovery')"),proc)
        js("document.querySelector('#applyRecovery').click()")
        wait_for(lambda: js("!!document.querySelector('#note')"),proc)
        js("""document.querySelector('[data-session="0"]').click()""")
        assert js("document.querySelector('#note').value")=='Windows 虚构会谈'
        assert js("document.querySelector('#currentName').textContent")=='小林（周三）'
        assert '2' in js("document.querySelector('#history').textContent")
        js("""document.querySelector('#history').click();document.querySelector('[data-restore="2"]').click()""")
        assert js("document.querySelector('#note').value")=='Windows 第二版'
        assert len(list((profile/'private').glob('before-restore-*.enc')))==1
        print('PASS restart, immediate access after restore')
        js("document.querySelector('#lock').click()")
        wait_for(lambda: js("document.querySelector('#snapshot')?.options.length>1"),proc)
        js("""document.querySelector('#snapshot').selectedIndex=1;
              document.querySelector('#pass').value='test-password-01';
              document.querySelector('#restoreText').value='恢复';
              document.querySelector('#restore').click()""")
        wait_for(lambda: js("!!document.querySelector('#applyRecovery')"),proc)
        js("document.querySelector('#applyRecovery').click()")
        wait_for(lambda: js("!!document.querySelector('#note')"),proc)
        assert len(list((profile/'private').glob('before-restore-*.enc')))==2
        print('PASS daily snapshot recovery and preserved copy')
        if '--large-vault' in sys.argv:
            ws.settimeout(60)
            dest = profile / 'rescue.json'
            js("store.data.template='测'.repeat(17_000_000);save().then(()=>lock())")
            assert '64 MiB' in js("document.querySelector('#rescueStatus').textContent")
            assert (profile/'private'/'records.enc').stat().st_size < 64*1024*1024
            js("document.querySelector('#rescue').click()")
            dialog=Desktop(backend="win32").window(process=proc.pid,class_name="#32770")
            started = time.monotonic()
            try:
                dialog.wait('visible',timeout=100)
            except Exception:
                print('Emergency backup status',js("document.querySelector('#rescueStatus')?.textContent"))
                raise
            print('Emergency backup picker seconds',round(time.monotonic()-started,1))
            dialog.child_window(class_name="Edit",found_index=0).set_edit_text(str(dest))
            dialog.child_window(control_id=1).click()
            wait_for(lambda:js("!document.querySelector('#leaveBackup').hidden"),proc)
            assert dest.stat().st_size > 64*1024*1024
            js("document.querySelector('#leaveBackup').click()")
            wait_for(lambda:js("!!document.querySelector('#restore')"),proc)
            def cdp(method, **params):
                ws.send(json.dumps(dict(id=2,method=method,params=params)))
                while True:
                    msg=json.loads(ws.recv())
                    if msg.get('id')==2:
                        return msg['result']
            root = cdp('DOM.getDocument')['root']['nodeId']
            node = cdp('DOM.querySelector', nodeId=root, selector='#file')['nodeId']
            cdp('DOM.setFileInputFiles', nodeId=node, files=[str(dest)])
            js("""document.querySelector('#pass').value='test-password-01';
                  document.querySelector('#restoreText').value='恢复';
                  document.querySelector('#restore').click()""")
            wait_for(lambda: js("!!document.querySelector('#applyRecovery')"),proc)
            js("document.querySelector('#applyRecovery').click()")
            wait_for(lambda: js("!!document.querySelector('#note')"),proc)
            assert js("store.data.template.length")==17_000_000
            assert js("store.data.template='';save().then(()=>revision===saved)")
            print('PASS oversized encrypted rescue, restore and shrink',dest.stat().st_size)
    finally:
        if ws:
            ws.close()
        if proc.poll() is None:
            subprocess.run(['powershell.exe','-NoProfile','-Command',f'(Get-Process -Id {proc.pid}).CloseMainWindow()'],check=True)
            try:
                proc.wait(5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
                raise
        time.sleep(1)


if __name__=='__main__':
    for port in (1234,11434,1337,5001,0):
        try:
            server=HTTPServer(("127.0.0.1",port),MockModel)
            break
        except OSError:
            continue
    threading.Thread(target=server.serve_forever,daemon=True).start()
    with tempfile.TemporaryDirectory(prefix='counselor-test-',ignore_cleanup_errors=True) as tmp:
        for first in [True,False]:
            exe = sys.argv[sys.argv.index('--upgrade-from')+1] if first and '--upgrade-from' in sys.argv else sys.argv[1]
            run(exe,Path(tmp),first)
