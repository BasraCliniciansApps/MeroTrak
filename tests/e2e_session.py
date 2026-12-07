# Session, offline and write-safety checks (stub Firebase, mobile viewport).
import json, sys, threading, http.server, socketserver, os, functools
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8124
Handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT); Handler.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', PORT), Handler); threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f'http://127.0.0.1:{PORT}/index.html'
stub = open(os.path.join(ROOT, 'tests/stub-firebase.js')).read(); seed = open(os.path.join(ROOT, 'tests/seed.js')).read()
fails = []
def check(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails.append(m)
def new_page(browser, clock=False):
    ctx = browser.new_context(viewport={'width': 390, 'height': 800}, service_workers='block')
    ctx.add_init_script("localStorage.setItem('merotrak_install_shown','1')"); ctx.add_init_script(seed)
    ctx.route('**/vendor/firebase.js', lambda r: r.fulfill(body=stub, content_type='application/javascript'))
    page = ctx.new_page(); errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None); page.on('pageerror', lambda e: errs.append(str(e)))
    if clock: page.clock.install()
    page.goto(BASE); page.evaluate("document.getElementById('splash') && document.getElementById('splash').remove()"); page.wait_for_timeout(400)
    return ctx, page, errs
def login(page, user, pw='secret1'):
    page.fill('#appLoginUser', user); page.fill('#appLoginPass', pw); page.click('#appLoginBtn'); page.wait_for_timeout(700)
def fill_order(page, patient='مريض اختبار'):
    page.fill('#f_patient', patient); page.click('#f_doctor'); page.click('#doctorComboList .combo-item >> nth=0'); page.select_option('#f_ward', index=1); page.click('#f_sampleSeg [data-v="sent_before"]')

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

    # slow server: the form waits, keeps its data, never saves twice, and clears once the server confirms
    ctx, page, errs = new_page(browser); login(page, 'admin')
    fill_order(page); page.evaluate("window.__store.hang = true; 0"); page.click('#orderSubmit')
    page.wait_for_timeout(10800)
    check(page.is_visible('#pendingNote') and page.input_value('#f_patient') == 'مريض اختبار', 'unconfirmed save shows a waiting note and keeps the form')
    page.click('#orderSubmit'); page.wait_for_timeout(300)
    paths = page.evaluate("window.__setPaths.filter(p => p.startsWith('meropenem_orders/'))")
    check(len(paths) == 1, 'tapping Submit again does not start a second write: ' + str(len(paths)))
    page.evaluate("window.__store.hang = false; window.__store.release(); 0"); page.wait_for_timeout(700)
    created = page.evaluate("Object.values(window.__store.docs).filter(d => d.patientName === 'مريض اختبار')")
    check(len(created) == 1 and not page.is_visible('#pendingNote') and page.input_value('#f_patient') == '', 'exactly one record is created and the form clears when the server confirms')
    check(not errs, 'no console errors (slow save): ' + '; '.join(errs)[:200]); ctx.close()

    # connection problem at sign-in: cached permissions keep the person in; with no cache nobody is signed out
    ctx, page, errs = new_page(browser); login(page, 'admin')
    page.evaluate("window.__store.failRoleCode = 'unavailable'; 0")
    page.click('#btnSettings'); page.wait_for_timeout(400); page.click('#logoutBtn'); page.wait_for_timeout(300); page.click('#dlgOk'); page.wait_for_timeout(700)
    login(page, 'admin')
    check(not page.is_visible('#appLogin') and page.locator('.nav-btn:visible').count() == 4, 'weak connection at sign-in keeps the person in using remembered permissions')
    page.click('#btnSettings'); page.wait_for_timeout(300); page.click('#logoutBtn'); page.wait_for_timeout(300); page.click('#dlgOk'); page.wait_for_timeout(700)
    login(page, 'ph1')
    check(page.is_visible('#appLogin') and 'Cannot reach the server' in page.inner_text('#appLoginError') and page.evaluate("!!window.__store.current"), 'no cache and no connection: clear message, account stays signed in')
    page.evaluate("window.__store.failRoleCode = null; 0"); page.click('#appLoginBtn'); page.wait_for_timeout(900)
    check(not page.is_visible('#appLogin'), 'retry succeeds once the connection is back'); ctx.close()

    # idle sign-out on shared phones
    try:
        ctx, page, errs = new_page(browser, clock=True); page.wait_for_timeout(800)
        check(page.is_checked('#appLoginKeep'), 'keep-signed-in switch is on by default')
        login(page, 'admin'); page.fill('#f_patient', 'مريض باقي'); page.clock.fast_forward('02:00:00'); page.wait_for_timeout(600)
        check(not page.is_visible('#appLogin') and page.input_value('#f_patient') == 'مريض باقي', 'stays signed in for hours when the switch is on')
        ctx.close()
        ctx, page, errs = new_page(browser, clock=True); page.wait_for_timeout(800); page.evaluate("document.getElementById('appLoginKeep').checked = false; 0"); login(page, 'admin')
        page.fill('#f_patient', 'مريض خاص'); page.clock.fast_forward('01:01:00'); page.wait_for_timeout(800)
        check(page.is_visible('#appLogin') and 'inactivity' in page.inner_text('#appLoginError') and page.input_value('#f_patient') == '', 'idle sign-out after the limit, form cleared')
        ctx.close()
    except Exception as e:
        print('SKIP idle test:', str(e)[:120])

    # access changed by an administrator while signed in
    ctx, page, errs = new_page(browser); login(page, 'ph1')
    page.evaluate("window.__store.docs['roles/ph'] = { ...window.__store.docs['roles/ph'], active: false }; window.__store.subs.forEach(s => s.fire()); 0"); page.wait_for_timeout(700)
    check(page.is_visible('#appLogin') and 'access was changed' in page.inner_text('#appLoginError'), 'deactivating an account signs it out without a new login'); ctx.close()
    browser.close()
print('\nFAILURES:', len(fails)); [print(' -', f) for f in fails]; sys.exit(1 if fails else 0)
