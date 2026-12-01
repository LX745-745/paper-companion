"""Real browser checks against the integrated server, temporary DB, no cloud/camera."""
from functools import partial
from http.server import ThreadingHTTPServer
import importlib.util
from pathlib import Path
import secrets
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import server

spec = importlib.util.spec_from_file_location('classroom_browser', ROOT / 'tests/classroom/browser_test.py')
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
BASE = ''
TOKENS = {role: secrets.token_urlsafe(24) for role in ('desktop', 'board', 'mobile')}


def workspace(browser, width=1600, height=1000, page_name='home'):
    context, page = qa.new_page(browser, {'width': width, 'height': height})
    page.goto(BASE + '/desktop?page=' + page_name, wait_until='domcontentloaded')
    page.wait_for_function("() => document.getElementById('connection').textContent.includes('同步在线')")
    return context, page


def embedded(page):
    page.wait_for_function("() => document.getElementById('classroom-container')?.getAttribute('aria-busy') === 'false' && document.getElementById('classroom-frame')?.contentWindow.__classroom?.ready === true", timeout=30000)
    return page.locator('#classroom-frame').element_handle().content_frame()


@qa.test_case('workspace-lazy-entry-and-rendering')
def test_entry(browser):
    context, page = workspace(browser)
    try:
        qa.check(page.locator('#classroom-frame').count() == 0, '3D renderer must not load on the home page')
        qa.check(page.locator('[data-smart-classroom-entry]').count() == 0, 'Old floating entry still exists')
        page.wait_for_function("() => document.querySelector('.brand .product-logo')?.naturalWidth > 0")
        qa.screenshot(page, 'workspace-01-home.png')
        page.locator('#navigation [data-view=classroom]').click()
        frame = embedded(page)
        qa.check('page=classroom' in page.url, 'Classroom route missing from history')
        qa.check(page.locator('#navigation [data-view=classroom]').get_attribute('class').find('active') >= 0, 'Sidebar not active')
        qa.check(frame.evaluate('window.__classroom.seatCount') == 24, 'Not the real 24-seat scene')
        qa.check(frame.locator('.demo-badge').is_visible(), 'Demo label missing')
        qa.check(not frame.locator('.workspace-back').is_visible(), 'Duplicate navigation in embedded view')
        qa.check(page.locator('#classroom-error').is_hidden(), 'Loaded view still shows error')
        page.wait_for_timeout(900)
        qa.screenshot(page, 'workspace-02-classroom.png')
    finally:
        context.close()


@qa.test_case('workspace-navigation-retains-selection-and-pauses-webgl')
def test_lifecycle(browser):
    context, page = workspace(browser, page_name='classroom')
    try:
        frame = embedded(page)
        x, y = qa.seat_point(frame, 'A1')
        # projectSeat returns coordinates relative to the embedded document.
        frame.locator('#scene').click(position={
            'x': x - frame.locator('#scene').bounding_box()['x'] + page.locator('#classroom-frame').bounding_box()['x'],
            'y': y - frame.locator('#scene').bounding_box()['y'] + page.locator('#classroom-frame').bounding_box()['y'],
        })
        qa.check(qa.state(frame)['selectedStudentId'] == 'stu-20240301', 'Embedded canvas picking failed')
        before = qa.state(frame)['renderFrame']
        page.locator('#navigation [data-view=home]').click()
        page.wait_for_timeout(250)
        stopped = qa.state(frame)['renderFrame']
        page.wait_for_timeout(500)
        qa.check(qa.state(frame)['renderFrame'] == stopped, 'Hidden classroom keeps rendering')
        qa.check(stopped >= before, 'Invalid renderer counter')
        page.go_back()
        page.wait_for_function("() => document.body.dataset.page === 'classroom'")
        page.wait_for_timeout(400)
        qa.check(qa.state(frame)['renderFrame'] > stopped, 'Returning does not resume renderer')
        qa.check(qa.state(frame)['selectedStudentId'] == 'stu-20240301', 'Selection lost on return')
    finally:
        context.close()


@qa.test_case('workspace-translation-draft-survives-classroom')
def test_draft(browser):
    context, page = workspace(browser)
    try:
        response = context.request.get(BASE + '/api/state', headers={'Authorization': 'Bearer ' + TOKENS['desktop']})
        current = response.json()
        if not current['title']:
            response = context.request.post(BASE + '/api/task', headers={'Authorization': 'Bearer ' + TOKENS['desktop']}, data={
                'action': 'create', 'title': '课堂集成隔离验收', 'direction': '英译汉', 'version': current['version'],
            })
            qa.check(response.ok, 'Cannot create isolated test task')
        page.locator('#navigation [data-view=transcript]').click()
        page.locator('#existing').wait_for(state='visible')
        page.locator('#source').fill('An unsaved draft stays in the learning workspace.')
        page.locator('#navigation [data-view=classroom]').click()
        embedded(page)
        page.wait_for_timeout(2200)  # exercise the normal state polling interval
        page.locator('#navigation [data-view=transcript]').click()
        qa.check(page.locator('#source').input_value() == 'An unsaved draft stays in the learning workspace.', 'Draft was lost')
        qa.check('有未保存编辑' in page.locator('#save-status').inner_text(), 'Dirty state was lost')
    finally:
        context.close()


@qa.test_case('workspace-narrow-layout-and-direct-link')
def test_responsive(browser):
    context, page = workspace(browser, width=390, height=844, page_name='classroom')
    try:
        frame = embedded(page)
        qa.check(page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Workspace horizontal overflow')
        qa.check(frame.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Embedded horizontal overflow')
        frame.locator('#toggle-rail').click()
        qa.check(frame.locator('#rail').get_attribute('class').find('open') >= 0, 'Mobile roster unavailable')
        qa.screenshot(page, 'workspace-03-mobile.png')
        page.goto(BASE + '/mobile', wait_until='domcontentloaded')
        page.wait_for_function("() => document.querySelector('.mp-header .product-logo')?.naturalWidth > 0")
        qa.screenshot(page, 'paper-companion-mobile-logo.png')
    finally:
        context.close()


@qa.test_case('workspace-standalone-return')
def test_return(browser):
    context, page = qa.new_page(browser)
    try:
        page.goto(BASE + '/classroom/')
        page.wait_for_function('() => window.__classroom?.ready === true')
        page.locator('.workspace-back').click()
        embedded(page)
        qa.check(page.locator('#navigation').is_visible(), 'Standalone cannot return to the workspace')
    finally:
        context.close()


@qa.test_case('workspace-load-error-and-retry')
def test_retry(browser):
    context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    page = context.new_page()
    try:
        page.route('**/classroom/src/main.js', lambda route: route.fulfill(
            status=200, content_type='text/javascript', body="throw new Error('isolated loader failure');"))
        page.goto(BASE + '/desktop?page=classroom')
        page.locator('#classroom-error').wait_for(state='visible', timeout=30000)
        qa.check('isolated loader failure' in page.locator('#classroom-error-text').inner_text(), 'Load error not reported')
        page.unroute('**/classroom/src/main.js')
        page.locator('#classroom-retry').click()
        embedded(page)
        qa.check(page.locator('#classroom-error').is_hidden(), 'Retry did not recover')
    finally:
        context.close()


def main():
    global BASE
    with tempfile.TemporaryDirectory(prefix='paper-classroom-browser-') as temp:
        db = Path(temp) / 'isolated.sqlite3'
        server.initialize_database(db)
        http = ThreadingHTTPServer(('127.0.0.1', 0), partial(server.Handler, database=db, tokens=TOKENS))
        worker = threading.Thread(target=http.serve_forever, daemon=True)
        worker.start()
        BASE = 'http://127.0.0.1:' + str(http.server_port)
        qa.URL = BASE + '/classroom/'
        qa.EXTRA_TESTS = [test_entry, test_lifecycle, test_draft, test_responsive, test_return, test_retry]
        try:
            return qa.main()
        finally:
            http.shutdown()
            http.server_close()
            worker.join(timeout=3)


if __name__ == '__main__':
    raise SystemExit(main())
