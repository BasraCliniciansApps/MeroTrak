import os, sys, threading, http.server, socketserver, functools
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8124
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
threading.Thread(target=socketserver.TCPServer(('127.0.0.1', PORT), H).serve_forever, daemon=True).start()
stub = open(f'{ROOT}/tests/stub-firebase.js').read(); seed = open(f'{ROOT}/tests/seed.js').read()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 780}, service_workers='block'); ctx.add_init_script(seed)
    ctx.route('**/vendor/firebase.js', lambda r: r.fulfill(body=stub, content_type='application/javascript'))
    pg = ctx.new_page(); pg.goto(f'http://127.0.0.1:{PORT}/index.html'); last = 0
    for i, t in enumerate([500, 1000, 1500, 2100]):
        pg.wait_for_timeout(t - last); last = t; pg.screenshot(path=f'/tmp/sp{i}.png')
    pg.wait_for_timeout(2200); print('splash removed:', pg.evaluate("!document.getElementById('splash')"), '| login visible:', pg.is_visible('#appLogin'))
    b.close()
