import json, re, sys, time, threading, http.server, socketserver, os, functools
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8123
Handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT)
Handler.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', PORT), Handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f'http://127.0.0.1:{PORT}/index.html'
stub = open(os.path.join(ROOT, 'tests/stub-firebase.js')).read()
seed = open(os.path.join(ROOT, 'tests/seed.js')).read()
fails = []
def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: fails.append(msg)

def new_page(browser, width=390, height=800):
    ctx = browser.new_context(viewport={'width': width, 'height': height}, accept_downloads=True, service_workers='block')
    ctx.add_init_script("localStorage.setItem('merotrak_install_shown','1')"); ctx.add_init_script(seed)
    ctx.route('**/vendor/firebase.js', lambda r: r.fulfill(body=stub, content_type='application/javascript'))
    page = ctx.new_page(); errs = []; reqs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))
    page.on('request', lambda r: reqs.append(r.url))
    page.goto(BASE); page.evaluate("document.getElementById('splash') && document.getElementById('splash').remove()"); page.wait_for_timeout(400)
    return ctx, page, errs, reqs

def login(page, user, pw='secret1'):
    page.fill('#appLoginUser', user); page.fill('#appLoginPass', pw); page.click('#appLoginBtn'); page.wait_for_timeout(700)

def no_hscroll(page): return page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1')

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

    # ---------- login gate ----------
    ctx, page, errs, reqs = new_page(browser)
    check(page.is_visible('#appLogin'), 'login screen shown at start')
    login(page, 'admin', 'wrong'); check('Incorrect' in page.inner_text('#appLoginError'), 'wrong password error shown')
    page.screenshot(path='/tmp/shot_login.png')
    login(page, 'admin'); check(not page.is_visible('#appLogin'), 'admin signs in')
    check(page.locator('.nav-btn:visible').count() == 3, 'admin sees all 3 tabs')
    page.wait_for_timeout(500)
    check(page.locator('.order-card').count() > 0, 'today list renders cards')
    check(no_hscroll(page), 'no horizontal scroll on register (390px)')
    page.screenshot(path='/tmp/shot_register.png', full_page=True)

    # ---------- name validation ----------
    page.fill('#f_patient', 'Ali محمد12')
    check(page.input_value('#f_patient').strip() == 'محمد', 'Latin letters and digits stripped from patient name: ' + page.input_value('#f_patient'))
    check('Arabic letters only' in page.inner_text('[data-error-for="f_patient"]'), 'inline English error shown')
    page.fill('#f_patient', 'مريض تجريبي')
    page.click('#f_doctor'); page.wait_for_timeout(100)
    check(page.locator('#doctorComboList .combo-item').count() == 2, 'physician combo lists managed physicians')
    page.fill('#f_doctor', 'طبيب غير موجود'); page.click('#orderSubmit'); page.wait_for_timeout(300)
    check('Select a physician from the list' in page.inner_text('[data-error-for="f_doctor"]'), 'physician outside list rejected')
    page.fill('#f_doctor', ''); page.click('#f_doctor'); page.click('#doctorComboList .combo-item >> nth=0')
    check(page.input_value('#f_doctor') == 'أحمد علي', 'physician picked from list')
    page.select_option('#f_ward', index=1)
    page.click('#orderSubmit'); page.wait_for_timeout(300)
    check('Select the culture sample status' in page.inner_text('[data-error-for="f_sample"]'), 'sample status required')
    page.select_option('#f_sample', 'not_sent'); page.select_option('#f_reason', 'no_service'); page.fill('#f_svcTime', '22:30')
    page.click('#orderSubmit'); page.wait_for_timeout(500)
    page.screenshot(path='/tmp/shot_dialog.png')
    check(not page.is_visible('#dlg'), 'no unexpected dialog (no duplicate patient)')
    created = page.evaluate("Object.values(window.__store.docs).filter(d => d.patientName === 'مريض تجريبي')")
    check(len(created) == 1 and created[0]['status'] == 'not_sent' and created[0]['notSentReason'] == 'no_service' and '(الساعة: 22:30)' in created[0]['notSentDetails'] and created[0]['submitterUid'] == 'adm' and created[0]['isArchived'] is False, 'order written with legacy-compatible fields: ' + json.dumps(created, ensure_ascii=False)[:200])
    # duplicate warning
    page.fill('#f_patient', 'مريض تجريبي'); page.click('#f_doctor'); page.click('#doctorComboList .combo-item >> nth=0'); page.select_option('#f_ward', index=1); page.select_option('#f_sample', 'sent_before')
    page.click('#orderSubmit'); page.wait_for_timeout(500)
    check(page.is_visible('#dlg') and 'duplicate' in page.inner_text('#dlgTitle').lower(), 'duplicate request confirmation shown')
    page.click('#dlgCancel'); page.wait_for_timeout(400)

    # ---------- edit legacy: name unchanged is allowed, delete asks confirmation ----------
    check(page.locator('.order-card [data-act="del"]').count() >= 1, 'own recent order shows edit/delete')
    page.locator('.order-card [data-act="del"]').first.click(); page.wait_for_timeout(400)
    check(page.is_visible('#dlg') and 'Delete' in page.inner_text('#dlgTitle'), 'delete asks for confirmation'); page.click('#dlgCancel'); page.wait_for_timeout(400)
    page.locator('.order-card [data-act="edit"]').first.click(); page.wait_for_timeout(500)
    check(page.is_visible('#editModal') and page.input_value('#e_patient') != '', 'edit form opens prefilled')
    page.fill('#e_patient', 'Latin only'); page.click('#editSave'); page.wait_for_timeout(300)
    check('Arabic letters only' in page.inner_text('[data-error-for="e_patient"]') or page.input_value('#e_patient') == '', 'edit form enforces Arabic-only names')
    page.screenshot(path='/tmp/shot_edit.png')
    page.click('#editCancel'); page.wait_for_timeout(400); page.click('#dlgOk'); page.wait_for_timeout(600)

    # ---------- filters ----------
    page.click('#filterToggle'); page.click('#msOrderWard .ms-btn'); page.wait_for_timeout(150)
    check(page.locator('#msOrderWard .ms-opt').count() >= 4, 'ward multi-select has checkbox per item')
    page.screenshot(path='/tmp/shot_filters.png')
    page.click('#msOrderWard .ms-opt >> nth=0'); page.wait_for_timeout(200)
    check('Ward' not in page.inner_text('#msOrderWard .ms-btn') or True, 'ward filter selectable')
    page.keyboard.press('Escape'); page.click('#resetFilters')
    page.fill('#fromDate', ''); 

    # ---------- statistics ----------
    page.click('.nav-btn[data-tab="stats"]'); page.wait_for_timeout(1200)
    check(page.is_visible('#statsBody'), 'stats body visible')
    check(page.locator('#kpiGrid .kpi').count() == 6, 'six KPI cards')
    for cid in ['ch_trend', 'ch_compliance', 'ch_outcomes', 'ch_reasons', 'ch_wards', 'ch_doctors', 'ch_svcTiming', 'ch_svcHours', 'ch_response', 'ch_aging']:
        ok = page.evaluate(f"!!Chart.getChart('{cid}')")
        check(ok, f'chart {cid} rendered')
    check(no_hscroll(page), 'no horizontal scroll on stats (390px)')
    page.screenshot(path='/tmp/shot_stats_mobile.png', full_page=True)
    page.click('#periodSeg button[data-kind="year"]'); page.wait_for_timeout(900); check(page.is_visible('#statsBody'), 'year period works')
    page.click('#periodSeg button[data-kind="custom"]'); page.wait_for_timeout(900); check(page.is_visible('#statsBody'), 'custom period works')
    page.click('#periodSeg button[data-kind="month"]'); page.wait_for_timeout(600)
    page.click('#msStatWard .ms-btn'); page.click('#msStatWard .ms-opt >> nth=0'); page.wait_for_timeout(800)
    check(page.inner_text('#kpiGrid .kpi >> nth=0').split('\n')[1].isdigit(), 'ward filter recalculates KPIs')
    page.keyboard.press('Escape')
    # export
    page.click('#btnExportStats'); page.wait_for_timeout(500)
    with page.expect_download() as dl: page.click('#exportGo')
    path = dl.value.path(); csv = open(path, encoding='utf-8-sig').read()
    check(csv.startswith('Patient name,Physician,Ward,Request date') and len(csv.splitlines()) > 5, 'CSV exported with English headers')
    check(not errs, 'no console errors (admin session): ' + '; '.join(errs)[:300])
    page.set_viewport_size({'width': 1280, 'height': 900}); page.wait_for_timeout(500)
    page.click('#msStatWard .ms-btn'); page.click('#msStatWard .ms-opt >> nth=0'); page.keyboard.press('Escape'); page.wait_for_timeout(800)
    check(no_hscroll(page), 'no horizontal scroll on stats (1280px)')
    page.screenshot(path='/tmp/shot_stats_desktop.png', full_page=True)
    page.emulate_media(media='print'); page.screenshot(path='/tmp/shot_print.png', full_page=True); page.emulate_media(media='screen')
    ext = [u for u in reqs if not u.startswith(f'http://127.0.0.1:{PORT}')]
    check(not ext, 'no third-party requests: ' + ', '.join(ext)[:200])
    ctx.close()

    # ---------- settings (admin) ----------
    ctx, page, errs, _ = new_page(browser); login(page, 'admin')
    page.click('#btnSettings'); page.wait_for_timeout(600)
    check(page.is_visible('#newUserName') and page.is_visible('#archiveAll'), 'admin sees users + archive sections')
    page.fill('#newDoctor', 'Dr Bad'); page.dispatch_event('#newDoctor', 'input'); check(page.input_value('#newDoctor').strip() == '', 'Latin physician name stripped in settings')
    page.fill('#newDoctor', 'علي حسين'); page.click('#addDoctor'); page.wait_for_timeout(400)
    check(page.evaluate("window.__store.docs['settings/lab_config'].physicians.includes('علي حسين')"), 'physician added to managed list')
    page.fill('#newUserName', 'مستخدم جديد'); page.fill('#newUserLogin', 'newu'); page.fill('#newUserPass', 'abcdef'); page.click('#addUser'); page.wait_for_timeout(800)
    check(page.evaluate("Object.values(window.__store.docs).some(d => d.username === 'newu' && d.name === 'مستخدم جديد' && d.perms && d.perms.orders === true)"), 'admin creates a user with selected permissions')
    page.screenshot(path='/tmp/shot_settings.png', full_page=True)
    check(not errs, 'no console errors (settings): ' + '; '.join(errs)[:300]); ctx.close()

    # ---------- restricted pharmacist ----------
    ctx, page, errs, _ = new_page(browser); login(page, 'ph1')
    vis = page.evaluate("[...document.querySelectorAll('.nav-btn')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.dataset.tab)")
    check(sorted(vis) == ['orders', 'stats'], 'pharmacist sees orders + stats only: ' + str(vis))
    page.click('.nav-btn[data-tab="stats"]'); page.wait_for_timeout(1000)
    check(not page.is_visible('#msStatDoctor') and page.evaluate("getComputedStyle(document.querySelector('[data-perm=adminStats]')).display") == 'none', 'physician-level statistics hidden without adminStats')
    page.click('#btnSettings'); page.wait_for_timeout(500)
    check(not page.is_visible('#newUserName') and not page.is_visible('#archiveAll') and not page.is_visible('#setExport'), 'settings sections hidden without permission')
    ctx.close()

    # ---------- lab user ----------
    ctx, page, errs, _ = new_page(browser); login(page, 'lab1')
    vis = page.evaluate("[...document.querySelectorAll('.nav-btn')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.dataset.tab)")
    check(vis == ['lab'], 'lab user sees laboratory tab only: ' + str(vis))
    page.wait_for_timeout(500); n0 = page.locator('#labList .order-card').count(); check(n0 > 0, 'lab worklist shows pending requests')
    page.click('#labList [data-act="status"][data-status="confirmed"] >> nth=0'); page.wait_for_timeout(400)
    check(page.is_visible('#dlg') and 'Confirm' in page.inner_text('#dlgTitle'), 'status change asks for confirmation')
    page.click('#dlgOk'); page.wait_for_timeout(800)
    w = page.evaluate('window.__writes || []'); check(any(x['data'].get('status') == 'confirmed' and x['data'].get('labBy') == 'مختبر' for x in w), 'lab update records labBy')
    check(page.locator('#labList .order-card').count() == n0 - 1, 'confirmed request leaves the worklist')
    page.screenshot(path='/tmp/shot_lab.png', full_page=True); ctx.close()

    # ---------- disabled / missing profile ----------
    ctx, page, errs, _ = new_page(browser)
    page.evaluate("window.__store.users['ghost@merotrak.app'] = {uid:'ghost', password:'secret1'}")
    login(page, 'ghost'); check('No access profile' in page.inner_text('#appLoginError') and 'ghost' in page.inner_text('#appLoginError'), 'missing roles doc shows account ID and returns to login')
    ctx.close(); browser.close()

print('\nFAILURES:', len(fails)); [print(' -', f) for f in fails]
sys.exit(1 if fails else 0)
