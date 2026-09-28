"""Run a local Python CLI with its vendored dependencies and optional in-memory rdt auth."""
import json, os, pathlib, runpy, sys
entry = pathlib.Path(sys.argv[1]).resolve()
sys.argv = [str(entry)] + sys.argv[2:]
sys.path[:0] = [str(entry.parent), str(entry.parent / 'vendor')]
secret = os.environ.pop('ALONGSIDE_RDT_CREDENTIAL', None)
if secret:
    from rdt_cli import auth
    credential = auth.Credential.from_dict(json.loads(secret))
    auth.get_credential = lambda: credential
    auth.load_credential = lambda: credential
    # Managed sessions never read another browser profile or save plaintext cookies.
    auth.extract_browser_credential = lambda: None
    auth.save_credential = lambda value: None
    auth.clear_credential = lambda: None
runpy.run_path(str(entry), run_name='__main__')
