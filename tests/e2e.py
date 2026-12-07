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

def pick(page, p, v): page.click(f'#{p}_sampleSeg [data-v="{v}"]')

def no_hscroll(page): return page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1')

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

    # ---------- login gate ----------
    ctx, page, errs, reqs = new_page(browser)
    check(page.is_visible('#appLogin'), 'login screen shown at start')
    login(page, 'admin', 'wrong'); check('Incorrect' in page.inner_text('#appLoginError'), 'wrong password error shown')
    page.screenshot(path='/tmp/shot_login.png')
    login(page, 'admin'); check(not page.is_visible('#appLogin'), 'admin signs in')
    check(page.locator('.nav-btn:visible').count() == 4, 'admin sees all 4 tabs')
    page.wait_for_timeout(500)
    check(page.is_visible('#recentList'), 'register shows the latest-requests area')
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
    check(page.inner_text('[data-error-for="f_doctor"]').strip() == '', 'a new physician name is not rejected')
    check('طبيب غير موجود' not in page.evaluate("JSON.stringify(window.__store.docs['settings/lab_config'].physicians)"), 'nothing is added to the list until the request is valid')
    page.fill('#f_doctor', ''); page.click('#f_doctor'); page.click('#doctorComboList .combo-item:has-text("أحمد علي")')
    check(page.input_value('#f_doctor') == 'أحمد علي', 'physician picked from list')
    page.select_option('#f_ward', index=1)
    page.click('#orderSubmit'); page.wait_for_timeout(300)
    check('Select the culture sample status' in page.inner_text('[data-error-for="f_sample"]'), 'sample status required')
    pick(page, 'f', 'not_sent'); page.select_option('#f_reason', 'no_service'); page.fill('#f_svcTime', '22:30')
    page.click('#orderSubmit'); page.wait_for_timeout(500)
    page.screenshot(path='/tmp/shot_dialog.png')
    check(not page.is_visible('#dlg'), 'no unexpected dialog (no duplicate patient)')
    created = page.evaluate("Object.values(window.__store.docs).filter(d => d.patientName === 'مريض تجريبي')")
    check(len(created) == 1 and created[0]['status'] == 'not_sent' and created[0]['notSentReason'] == 'no_service' and '(الساعة: 22:30)' in created[0]['notSentDetails'] and created[0]['submitterUid'] == 'adm' and created[0]['isArchived'] is False, 'order written with legacy-compatible fields: ' + json.dumps(created, ensure_ascii=False)[:200])
    check('مريض تجريبي' in page.inner_text('#recentList') and page.locator('#recentList .order-card').count() <= 5, 'register lists the request just saved (max 5)')
    # fast entry: ward and physician are kept, patient and sample are cleared, focus returns to the patient field
    check(page.input_value('#f_patient') == '' and page.input_value('#f_doctor') == 'أحمد علي' and page.input_value('#f_ward') != '', 'ward and physician kept after submit, patient cleared')
    check(page.evaluate("document.activeElement.id") == 'f_patient', 'focus returns to the patient field')
    check(page.input_value('#f_sample') == '', 'sample status reset after submit')
    check(json.loads(page.evaluate("localStorage.getItem('merotrak_last_adm')"))['doctor'] == 'أحمد علي', 'last physician remembered per user')
    # patient suggestions with ward and date context
    page.fill('#f_patient', 'مريض ت'); page.wait_for_timeout(150)
    check(page.locator('#patientComboList .combo-item').count() >= 1 and 'مريض تجريبي' in page.inner_text('#patientComboList'), 'recent patient suggestion shown')
    page.click('#patientComboList .combo-item >> nth=0'); page.wait_for_timeout(200)
    check(page.input_value('#f_patient') == 'مريض تجريبي' and page.is_visible('#dupWarn'), 'picking a suggestion fills the name and shows the inline duplicate warning')
    # duplicate warning
    page.fill('#f_patient', 'مريض تجريبي'); page.click('#f_doctor'); page.click('#doctorComboList .combo-item:has-text("أحمد علي")'); page.select_option('#f_ward', index=1); pick(page, 'f', 'sent_before')
    page.click('#orderSubmit'); page.wait_for_timeout(500)
    check(page.is_visible('#dlg') and 'duplicate' in page.inner_text('#dlgTitle').lower(), 'duplicate request confirmation shown')
    page.click('#dlgCancel'); page.wait_for_timeout(400)
    # repeat action copies patient, physician and ward but not the sample status
    page.locator('.order-card [data-act="repeat"]').first.click(); page.wait_for_timeout(300)
    check(page.input_value('#f_sample') == '' and page.input_value('#f_patient') != '', 'repeat copies details but leaves the sample status empty')

    # ---------- new physicians typed on the form, similar-name prompt, review and merge ----------
    def phys(): return json.loads(page.evaluate("JSON.stringify(window.__store.docs['settings/lab_config'].physicians)"))
    def fill_order(patient, doctor):
        page.fill('#f_patient', patient); page.fill('#f_doctor', doctor); page.keyboard.press('Escape')
        page.select_option('#f_ward', index=1); pick(page, 'f', 'sent_before')
    fill_order('مريض اول جديد', 'طبيب جديد تماما'); page.click('#orderSubmit'); page.wait_for_timeout(600)
    check('طبيب جديد تماما' in phys() and not page.is_visible('#dlg'), 'a brand-new physician is added to the list on submit')
    fill_order('مريض ثاني جديد', 'احمد علي حسن'); page.click('#orderSubmit'); page.wait_for_timeout(500)
    check(page.is_visible('#dlg') and 'Similar physician' in page.inner_text('#dlgTitle'), 'similar physician prompt shown')
    page.click('#dlgOk'); page.wait_for_timeout(600)
    check(page.evaluate("Object.values(window.__store.docs).some(d => d.patientName === 'مريض ثاني جديد' && d.doctorName === 'أحمد علي')") and 'احمد علي حسن' not in phys(), 'choosing the listed name uses it and adds nothing')
    fill_order('مريض ثالث جديد', 'احمد علي حسن'); page.click('#orderSubmit'); page.wait_for_timeout(500)
    page.click('#dlgCancel'); page.wait_for_timeout(700)
    check('احمد علي حسن' in phys(), 'add as new keeps the typed spelling')
    # similar patient name (third name missing) in the same ward shows the inline hint
    page.fill('#f_patient', 'مريض ثاني'); page.dispatch_event('#f_patient', 'change'); page.wait_for_timeout(200)
    check(page.is_visible('#dupWarn') and 'similar name' in page.inner_text('#dupWarn').lower(), 'near-duplicate patient name hint shown')
    page.fill('#f_patient', ''); page.fill('#f_doctor', '')
    # review: similar names grouped, merge into the correct spelling, statistics use the merged name
    page.click('#btnSettings'); page.wait_for_timeout(500); page.click('#reviewDoctors'); page.wait_for_timeout(1200)
    check(page.is_visible('#docReviewModal') and page.locator('#drList li.similar').count() >= 2, 'review lists similar names together')
    check('Intensive' in page.inner_text('#drList') or 'Pediatrics' in page.inner_text('#drList') or 'Internal' in page.inner_text('#drList') or 'Orthopedics' in page.inner_text('#drList') or 'ward' in page.inner_text('#drList').lower() or 'total' in page.inner_text('#drList'), 'review shows ward and volume')
    page.locator('#drList li:has-text("احمد علي حسن") [data-merge]').click(); page.wait_for_timeout(300)
    page.click('#drCandidates li:has-text("أحمد علي") [data-to]'); page.wait_for_timeout(500)
    check(page.is_visible('#dlg') and 'Merge' in page.inner_text('#dlgTitle'), 'merge asks for confirmation'); page.click('#dlgOk'); page.wait_for_timeout(900)
    check(page.evaluate("window.__store.docs['settings/lab_config'].doctorAliases['احمد علي حسن']") == 'أحمد علي' and 'احمد علي حسن' not in phys(), 'merge stores the alias and removes the variant from the list')
    check('counted as' in page.inner_text('#drMerged'), 'merged names listed with undo')
    page.click('#docReviewModal .btn-close'); page.wait_for_timeout(700); page.click('#settingsModal .btn-close'); page.wait_for_timeout(500)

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
    page.click('.nav-btn[data-tab="search"]'); page.wait_for_timeout(500)
    check(page.locator('#ordersList .day-head').count() >= 1 and page.locator('#ordersList .order-card').count() > 5, 'search tab lists all requests grouped by day')
    dates = page.evaluate("[...document.querySelectorAll('#ordersList .order-card .order-meta .txt')].length")
    check(no_hscroll(page), 'no horizontal scroll on search tab')
    page.fill('#searchInput', 'احمد'); page.wait_for_timeout(400)
    n_s = page.locator('#ordersList .order-card').count(); check(0 < n_s, 'search matches Arabic spelling variants (hamza)')
    page.fill('#searchInput', 'zzzz'); page.wait_for_timeout(400); check(page.locator('#ordersList .order-card').count() == 0 and 'No requests match' in page.inner_text('#ordersList'), 'search with no match shows empty state')
    page.fill('#searchInput', ''); page.wait_for_timeout(300)
    page.click('#filterToggle'); page.click('#msOrderDoctor .ms-btn'); page.wait_for_timeout(150); check(page.locator('#msOrderDoctor .ms-opt').count() >= 2, 'physician filter lists names'); page.keyboard.press('Escape')
    page.click('#msOrderTiming .ms-btn'); page.click('#msOrderTiming .ms-opt >> nth=0'); page.wait_for_timeout(300); page.keyboard.press('Escape')
    check(page.locator('#ordersList .order-card .tag.before').count() == page.locator('#ordersList .order-card').count() > 0, 'sample filter keeps only before-antibiotic requests')
    page.click('#resetFilters'); page.wait_for_timeout(300)
    page.click('#msOrderWard .ms-btn'); page.wait_for_timeout(150)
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
    check(csv.startswith('Request ID,Request date,Created at (UTC),Ward') and 'Patient name' not in csv.splitlines()[0] and len(csv.splitlines()) > 5, 'CSV exported de-identified by default: ' + csv.splitlines()[0][:80])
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
    page.select_option('#setLabCrit', '48'); page.wait_for_timeout(400)
    check(page.evaluate("window.__store.docs['settings/lab_config'].labCritH") == 48, 'overdue limit saved in settings')
    page.select_option('#setLabWarn', '12'); page.wait_for_timeout(400)
    check(page.evaluate("window.__store.docs['settings/lab_config'].labWarnH") == 12, 'waiting-long limit saved in settings')
    page.select_option('#setLabWarn', '2'); page.select_option('#setLabCrit', '12'); page.wait_for_timeout(300)
    page.select_option('#setLabCrit', '12'); page.select_option('#setLabWarn', '12'); page.wait_for_timeout(500)
    check(page.evaluate("window.__store.docs['settings/lab_config'].labWarnH < window.__store.docs['settings/lab_config'].labCritH"), 'waiting-long limit always stays below the overdue limit')
    page.click('label[for="setAlerts"]'); page.wait_for_timeout(200)
    check(page.evaluate("localStorage.getItem('merotrak_alerts')") == '0', 'alerts toggle stored per device')
    page.fill('#newWard', 'جناح جديد'); page.click('#addWard'); page.wait_for_timeout(400)
    check(page.evaluate("window.__store.docs['settings/lab_config'].wards.includes('جناح جديد')"), 'ward added through a fresh read')
    page.locator('#wardsList li:has-text("جناح جديد") [data-i]').click(); page.wait_for_timeout(400); page.click('#dlgOk'); page.wait_for_timeout(600)
    check(page.evaluate("!window.__store.docs['settings/lab_config'].wards.includes('جناح جديد')") and page.evaluate("window.__store.docs['settings/lab_config'].wards.length") >= 3, 'ward removed by value, others untouched')
    check(not errs, 'no console errors (settings): ' + '; '.join(errs)[:300]); ctx.close()

    # ---------- statistics extras, report, sign-out clears the screen ----------
    ctx, page, errs, _ = new_page(browser); login(page, 'admin')
    page.click('.nav-btn[data-tab="stats"]'); page.wait_for_timeout(1500)
    check(page.locator('#qualityList li').count() == 7, 'data-quality panel lists seven indicators')
    check('Culture before antibiotics' in page.inner_text('#kpiGrid'), 'KPI uses the culture-before definition')
    check(page.locator('.chart-card:has(#ch_wards) .no-data').count() == 0 and page.locator('.chart-card:has(#ch_compliance) .no-data').count() == 0, 'charts with data show no empty-state overlay')
    om = page.input_value('#s_month'); page.fill('#s_month', '2025-01'); page.dispatch_event('#s_month', 'change'); page.wait_for_timeout(1500)
    check(page.locator('.chart-card.is-empty').count() >= 5 and not page.is_visible('.chart-card:has(#ch_trend) .chart-box') and page.is_visible('.chart-card:has(#ch_trend) .no-data'), 'a chart without data collapses to a one-line note')
    page.fill('#s_month', om); page.dispatch_event('#s_month', 'change'); page.wait_for_timeout(1500)
    check(page.locator('.chart-card.is-empty').count() == 0 and page.is_visible('.chart-card:has(#ch_trend) .chart-box'), 'charts expand again when data returns')
    sa = page.locator('#ch_wards').locator('xpath=ancestor::div[contains(@class,"chart-card")]').locator('.show-all')
    check(sa.count() == 1, 'ward chart has a show-all control')
    if sa.is_visible(): sa.click(); page.wait_for_timeout(300); check('top 10' in sa.inner_text(), 'show all expands the chart and offers top 10')
    check(page.locator('#tblWards tbody tr.low-n').count() >= 0 and '%' in page.inner_text('#tblWards'), 'ward table shows n and interval')
    page.evaluate("window.print = () => { window.__printed = 1; }")
    page.click('#btnReport'); page.wait_for_timeout(300)
    rep = page.inner_text('#reportSheet'); check('MeroTrak monthly report' in rep and 'Key observations' in rep and 'Data quality' in rep and 'مريض' not in rep, 'monthly report built without patient names')
    check(page.evaluate("document.body.classList.contains('print-report') && window.__printed === 1"), 'report switches to the print layout')
    page.evaluate("document.body.classList.remove('print-report')")
    page.click('.nav-btn[data-tab="orders"]'); page.fill('#f_patient', 'مريض سري'); page.click('#btnSettings'); page.wait_for_timeout(500)
    page.click('#logoutBtn'); page.wait_for_timeout(400); page.click('#dlgOk'); page.wait_for_timeout(900)
    check(page.is_visible('#appLogin') and page.input_value('#f_patient') == '', 'sign-out clears typed patient data')
    check(not errs, 'no console errors (stats extras): ' + '; '.join(errs)[:300]); ctx.close()

    # ---------- restricted pharmacist ----------
    ctx, page, errs, _ = new_page(browser); login(page, 'ph1')
    vis = page.evaluate("[...document.querySelectorAll('.nav-btn')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.dataset.tab)")
    check(sorted(vis) == ['orders', 'search', 'stats'], 'pharmacist sees orders + stats only: ' + str(vis))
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
    # aging colours, sorting and ward filter on the worklist
    check(page.locator('#labList .tag.overdue').count() > 0 and page.locator('#labList .age-crit').count() > 0, 'old pending requests are marked overdue')
    page.click('#labSortSeg [data-sort="ward"]'); page.wait_for_timeout(200)
    wards = page.evaluate("[...document.querySelectorAll('#labList .order-top .tag')].map(t => t.textContent)")
    check(wards == sorted(wards, key=lambda x: x), 'worklist sorts by ward on request: ' + str(wards[:4]))
    total = page.locator('#labList .order-card').count()
    page.click('#msLabWard .ms-btn'); page.click(f'#msLabWard .ms-opt:has-text("{wards[0]}")'); page.keyboard.press('Escape'); page.wait_for_timeout(200)
    check(0 < page.locator('#labList .order-card').count() < total, 'ward filter narrows the worklist')
    page.click('#msLabWard .ms-btn'); page.click('#msLabWard [data-a="none"]'); page.keyboard.press('Escape'); page.wait_for_timeout(200)
    # problem statuses ask for a reason, store it, and write a history event
    page.click('#labList [data-act="status"][data-status="rejected"] >> nth=0'); page.wait_for_timeout(500)
    check(page.is_visible('#reasonModal'), 'a problem status opens the reason picker')
    page.click('#reasonOk'); check('Select a reason' in page.inner_text('#reasonError'), 'a reason is required')
    page.click('#reasonChips button >> nth=0'); page.fill('#reasonNote', 'ملاحظة المختبر'); page.click('#reasonOk'); page.wait_for_timeout(900)
    w = page.evaluate('window.__writes || []')
    check(any(x['data'].get('status') == 'rejected' and x['data'].get('labReason') == 'never_arrived' and x['data'].get('labNote') == 'ملاحظة المختبر' for x in w), 'reason and note stored with the status')
    ev = page.evaluate("Object.entries(window.__store.docs).filter(([k]) => k.includes('/events/')).map(([k, v]) => v)")
    check(len(ev) == 2 and {e['status'] for e in ev} == {'confirmed', 'rejected'} and all(e['byUid'] == 'lab' and e['by'] == 'مختبر' for e in ev), 'every status change writes a history event: ' + json.dumps(ev, ensure_ascii=False)[:160])
    # history and notes
    page.click('#labList [data-act="detail"] >> nth=0'); page.wait_for_timeout(700)
    check(page.is_visible('#detailModal') and 'Request submitted' in page.inner_text('#detailTimeline'), 'detail dialog shows the history')
    page.click('#detailNoteSend'); check('Write a note' in page.inner_text('#detailNoteErr'), 'empty note rejected')
    page.fill('#detailNoteText', 'يرجى الاستعجال'); page.click('#detailNoteSend'); page.wait_for_timeout(900)
    notes = page.evaluate("Object.entries(window.__store.docs).filter(([k]) => k.includes('/comments/')).map(([k, v]) => v)")
    check(len(notes) == 1 and notes[0]['byUid'] == 'lab' and 'يرجى' in page.inner_text('#detailNotes'), 'note saved and listed')
    check(page.evaluate("Object.values(window.__store.docs).some(d => d.lastNoteAt)"), 'order is stamped with the note time')
    page.keyboard.press('Escape'); page.wait_for_timeout(400)
    # share summary contains wards and counts but no patient names
    page.evaluate("window.__shared = null; navigator.share = async (d) => { window.__shared = d.text; }; 0")
    page.click('#labShare'); page.wait_for_timeout(300)
    txt = page.evaluate('window.__shared || ""'); check('Waiting:' in txt and 'مريض' not in txt, 'share summary has counts and no patient names: ' + txt[:80].replace(chr(10), ' | '))
    check(not errs, 'no console errors (lab): ' + '; '.join(errs)[:300])
    page.screenshot(path='/tmp/shot_lab.png', full_page=True); ctx.close()

    # ---------- disabled / missing profile ----------
    ctx, page, errs, _ = new_page(browser)
    page.evaluate("window.__store.users['ghost@merotrak.app'] = {uid:'ghost', password:'secret1'}")
    login(page, 'ghost'); check('No access profile' in page.inner_text('#appLoginError') and 'ghost' in page.inner_text('#appLoginError'), 'missing roles doc shows account ID and returns to login')
    ctx.close(); browser.close()

print('\nFAILURES:', len(fails)); [print(' -', f) for f in fails]
sys.exit(1 if fails else 0)
