"""
真实浏览器验收（Python + Playwright）。
覆盖：canvas 点击拾取、换座模式真实鼠标拖拽、空座移动、四类面板、
搜索、刷新持久化与撤销、Esc / pointercancel 取消、手机宽度无横溢出、
控制台错误、损坏历史回退。

运行前先启动静态服务（项目自带）：
    python server.py --port 8786
然后：
    python tests/browser_test.py
可用 CLASSROOM_URL 覆盖地址。截图与 JSON 结果写入 evidence/。
"""
from __future__ import annotations

import json
import os
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    print("需要 Playwright：pip install playwright && playwright install chromium", file=sys.stderr)
    raise SystemExit(2)

ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "verification" / "classroom"
URL = os.environ.get("CLASSROOM_URL", "http://127.0.0.1:8786")
STORAGE_KEY = "smart-classroom.assignments.v1"

EXTRA_TESTS = []
RESULTS: list[dict] = []
SHOTS: list[str] = []
CONSOLE_ERRORS: list[str] = []


def check(condition, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def wait_ready(page) -> None:
    page.goto(URL, wait_until="domcontentloaded")
    page.wait_for_function(
        "() => window.__classroom && window.__classroom.ready === true", timeout=25000
    )
    page.wait_for_timeout(600)


def state(page) -> dict:
    return page.evaluate("() => window.__classroom.getState()")


def seat_point(page, seat_id: str) -> tuple[float, float]:
    point = page.evaluate("(id) => window.__classroom.projectSeat(id)", seat_id)
    check(point is not None, f"座位 {seat_id} 无法投影")
    check(point.get("visible") is True, f"座位 {seat_id} 不在视野内: {point}")
    return float(point["x"]), float(point["y"])


def student_at(page, seat_id: str) -> str | None:
    return state(page)["assignments"].get(seat_id)


def screenshot(page, name: str) -> str:
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    path = EVIDENCE / name
    page.screenshot(path=str(path))
    SHOTS.append(str(path.relative_to(ROOT)).replace("\\", "/"))
    return str(path)


def drag(page, source: str, target: str, steps: int = 14) -> None:
    x1, y1 = seat_point(page, source)
    x2, y2 = seat_point(page, target)
    page.mouse.move(x1, y1)
    page.mouse.down()
    for index in range(1, steps + 1):
        page.mouse.move(x1 + (x2 - x1) * index / steps, y1 + (y2 - y1) * index / steps)
        page.wait_for_timeout(16)
    page.mouse.up()
    page.wait_for_timeout(450)


def new_page(browser, viewport=None):
    context = browser.new_context(viewport=viewport or {"width": 1440, "height": 900})
    page = context.new_page()
    page.on(
        "console",
        lambda message: CONSOLE_ERRORS.append(f"console.error: {message.text}")
        if message.type == "error"
        else None,
    )
    page.on("pageerror", lambda error: CONSOLE_ERRORS.append(f"pageerror: {error}"))
    return context, page


def test_case(name):
    def decorator(func):
        func.__test_name__ = name
        return func

    return decorator


@test_case("page-ready")
def test_ready(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        box = page.locator("#scene").bounding_box()
        check(box and box["width"] > 200 and box["height"] > 200, f"画布尺寸异常: {box}")
        check(page.evaluate("() => document.documentElement.dataset.classroomReady") == "true", "缺少 ready 标记")
        screenshot(page, "browser-01-overview.png")
    finally:
        context.close()


@test_case("canvas-click-pick")
def test_click(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        x, y = seat_point(page, "A1")
        page.mouse.click(x, y)
        page.wait_for_timeout(300)
        snapshot = state(page)
        check(snapshot["selectedStudentId"] == "stu-20240301", f"点选 A1 未选中陈星宇: {snapshot['selectedStudentId']}")
        text = page.locator("#detail").inner_text()
        check("陈星宇" in text and "20240301" in text, "详情面板未显示姓名/学号")
        check("A1" in text, "详情面板未显示座位")
        screenshot(page, "browser-02-selected-a1.png")
    finally:
        context.close()


@test_case("swap-drag-a1-a2")
def test_swap_drag(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        a1 = student_at(page, "A1")
        a2 = student_at(page, "A2")
        x, y = seat_point(page, "A1")
        page.mouse.click(x, y)
        page.wait_for_timeout(200)
        page.click("#swap-toggle")
        page.wait_for_timeout(200)
        check(state(page)["swapMode"] is True, "换座模式未开启")

        before_selection = state(page)["selectedStudentId"]
        drag(page, "A1", "A2")

        snapshot = state(page)
        check(snapshot["assignments"]["A1"] == a2, f"A1 未换成 A2 学生: {snapshot['assignments']['A1']}")
        check(snapshot["assignments"]["A2"] == a1, f"A2 未换成 A1 学生: {snapshot['assignments']['A2']}")
        check(len(snapshot["history"]) == 1, f"换座历史条数异常: {len(snapshot['history'])}")
        check(snapshot["selectedStudentId"] == before_selection, "换座不应改变当前选择的学生")
        check(snapshot["history"][0]["a"]["seatId"] == "A1", "历史记录起点错误")
        screenshot(page, "browser-03-after-drag.png")
    finally:
        context.close()


@test_case("move-to-empty-seat")
def test_empty_seat(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        check(student_at(page, "A6") is None, "A6 应为空座")
        moved = student_at(page, "A3")
        check(moved is not None, "A3 应有学生")
        page.click("#swap-toggle")
        page.wait_for_timeout(150)
        drag(page, "A3", "A6")
        snapshot = state(page)
        check(snapshot["assignments"]["A6"] == moved, "学生未移动到空座")
        check(snapshot["assignments"]["A3"] is None, "原座位未清空")
        screenshot(page, "browser-04-moved-to-empty.png")
    finally:
        context.close()


@test_case("detail-tabs")
def test_tabs(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        x, y = seat_point(page, "A1")
        page.mouse.click(x, y)
        page.wait_for_timeout(250)

        check(page.locator("[data-tab='learning']").count() == 1, "缺少学习状态标签")
        body = page.locator(".tab-body").inner_text()
        check("当前科目" in body and "学习任务" in body, "学习状态内容缺失")

        page.click("[data-tab='posture']")
        page.wait_for_timeout(200)
        body = page.locator(".tab-body").inner_text()
        check("采样序列" in body and "姿态" in body, "坐姿分析内容缺失")

        page.click("[data-tab='photos']")
        page.wait_for_timeout(200)
        photos = page.locator("[data-photo]")
        check(photos.count() >= 1, "拍题记录为空")
        photos.first.locator("summary").click()
        page.wait_for_timeout(200)
        body = page.locator(".tab-body").inner_text()
        for label in ("识别文字", "批改", "订正"):
            check(label in body, f"拍题记录缺少「{label}」")
        screenshot(page, "browser-05-photos-tab.png")

        page.click("[data-tab='errors']")
        page.wait_for_timeout(200)
        body = page.locator(".tab-body").inner_text()
        check("错误" in body or "暂无" in body, "错误总结内容缺失")
        screenshot(page, "browser-06-errors-tab.png")
    finally:
        context.close()


@test_case("search-student")
def test_search(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        page.fill("#search", "20240315")
        page.wait_for_timeout(250)
        check(page.locator("[data-student]").count() >= 1, "搜索未过滤出结果")
        page.press("#search", "Enter")
        page.wait_for_timeout(300)
        check(state(page)["selectedStudentId"] == "stu-20240315", "搜索回车未定位到邵明远")
        check("邵明远" in page.locator("#detail").inner_text(), "详情面板未显示搜索结果")
    finally:
        context.close()


@test_case("reload-persistence-undo")
def test_reload(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        a1 = student_at(page, "A1")
        a2 = student_at(page, "A2")
        page.click("#swap-toggle")
        page.wait_for_timeout(150)
        drag(page, "A1", "A2")
        check(state(page)["assignments"]["A1"] == a2, "换座未生效")

        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => window.__classroom && window.__classroom.ready === true", timeout=25000)
        page.wait_for_timeout(500)
        snapshot = state(page)
        check(snapshot["assignments"]["A1"] == a2, "刷新后换座未恢复")
        check(snapshot["assignments"]["A2"] == a1, "刷新后换座未恢复（A2）")
        check(snapshot["history"], "刷新后历史为空")

        page.click("#undo")
        page.wait_for_timeout(400)
        restored = state(page)
        check(restored["assignments"]["A1"] == a1, "撤销后 A1 未恢复")
        check(restored["assignments"]["A2"] == a2, "撤销后 A2 未恢复")
        screenshot(page, "browser-07-after-undo.png")
    finally:
        context.close()


@test_case("escape-cancel")
def test_escape(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        before = state(page)["assignments"]
        page.click("#swap-toggle")
        page.wait_for_timeout(150)
        x, y = seat_point(page, "B1")
        page.mouse.click(x, y)
        page.wait_for_timeout(250)
        page.keyboard.press("Escape")
        page.wait_for_timeout(250)
        after = state(page)
        check(after["assignments"] == before, "Esc 后座位映射被改变")
        check(len(after["history"]) == 0, "Esc 不应写入换座历史")
    finally:
        context.close()


@test_case("pointercancel-cancel")
def test_pointercancel(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        before = state(page)["assignments"]
        page.click("#swap-toggle")
        page.wait_for_timeout(150)
        x, y = seat_point(page, "A4")
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + 40, y + 30)
        page.wait_for_timeout(120)
        page.evaluate(
            "() => document.querySelector('#scene').dispatchEvent(new PointerEvent('pointercancel', {bubbles: true, pointerId: 1}))"
        )
        page.wait_for_timeout(250)
        page.mouse.up()
        page.wait_for_timeout(300)
        after = state(page)
        check(after["assignments"] == before, "pointercancel 后座位映射被改变")
        check(len(after["history"]) == 0, "pointercancel 不应写入换座历史")
    finally:
        context.close()


@test_case("desk-capture-pauses-posture")
def test_capture(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        x, y = seat_point(page, "A1")
        page.mouse.click(x, y)
        page.wait_for_timeout(250)
        initial = page.evaluate("() => window.__classroom.projectSeat('A2').x")
        page.click("[data-inspect-desk]")
        page.wait_for_function("""(initial) =>
            Math.abs(window.__classroom.projectSeat('A2').x - initial) > 100""", arg=initial)
        page.wait_for_timeout(1200)
        screenshot(page, "classroom-desk-seated.png")
        page.click("[data-desk-mode='capture']")
        page.wait_for_timeout(1500)
        check(state(page)["deskModes"]["A1"] == "capture", "课桌未切到拍题模式")
        page.click("[data-tab='posture']")
        page.wait_for_timeout(250)
        body = page.locator(".tab-body").inner_text()
        check("暂停" in body, "拍题模式下未提示坐姿采样暂停")
        check("拍题模式" in page.locator("#detail").inner_text(), "课桌卡未显示拍题模式")
        screenshot(page, "browser-08-capture-pause.png")
        screenshot(page, "classroom-desk-capture.png")
    finally:
        context.close()


@test_case("mobile-no-horizontal-overflow")
def test_mobile(browser):
    context, page = new_page(browser, viewport={"width": 390, "height": 844})
    try:
        wait_ready(page)
        page.wait_for_timeout(400)
        metrics = page.evaluate(
            """() => {
                window.scrollTo(600, 0);
                const bodyRect = document.body.getBoundingClientRect();
                return {
                    scrollX: window.scrollX,
                    innerWidth: window.innerWidth,
                    docClient: document.documentElement.clientWidth,
                    bodyWidth: bodyRect.width,
                    appWidth: document.getElementById('app').getBoundingClientRect().width,
                    canvas: document.querySelector('#scene').getBoundingClientRect().width,
                };
            }"""
        )
        check(metrics["scrollX"] == 0, f"页面可横向滚动: {metrics}")
        viewport = metrics["docClient"] or metrics["innerWidth"]
        check(metrics["bodyWidth"] <= viewport + 1, f"body 超出可视宽度: {metrics}")
        check(metrics["appWidth"] <= viewport + 1, f"主容器超出可视宽度: {metrics}")
        check(metrics["canvas"] <= viewport + 1, f"画布超出可视宽度: {metrics}")
        page.click("#toggle-rail")
        page.wait_for_timeout(300)
        check(page.locator("#rail").evaluate("el => el.getBoundingClientRect().left") >= -1, "名单抽屉未展开")
        screenshot(page, "browser-09-mobile.png")
    finally:
        context.close()


@test_case("corrupt-history-fallback")
def test_corrupt_history(browser):
    context, page = new_page(browser)
    try:
        wait_ready(page)
        snapshot = state(page)
        assignments = snapshot["assignments"]
        forged = {
            "v": 1,
            "assignments": assignments,
            "history": [
                {
                    "id": "forged",
                    "at": "2026-11-16T02:00:00.000Z",
                    "a": {"seatId": "A1", "studentId": assignments["A3"]},
                    "b": {"seatId": "A2", "studentId": assignments["A2"]},
                }
            ],
        }
        page.evaluate(
            "(payload) => window.localStorage.setItem('smart-classroom.assignments.v1', JSON.stringify(payload))",
            forged,
        )
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => window.__classroom && window.__classroom.ready === true", timeout=25000)
        page.wait_for_timeout(500)
        after = state(page)
        check(after["historyDropped"] is True, "未标记丢弃伪造历史")
        check(after["history"] == [], "伪造历史未被丢弃")
        check(after["assignments"] == assignments, "损坏历史不应改变当前座位")
        check(page.locator("#undo").is_disabled(), "没有历史时撤销按钮应禁用")
        screenshot(page, "browser-10-corrupt-history.png")
    finally:
        context.close()


def main() -> int:
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    started = datetime.now(timezone.utc)
    tests = [
        test_ready,
        test_click,
        test_swap_drag,
        test_empty_seat,
        test_tabs,
        test_search,
        test_reload,
        test_escape,
        test_pointercancel,
        test_capture,
        test_mobile,
        test_corrupt_history,
    ]

    tests += EXTRA_TESTS
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--enable-unsafe-swiftshader"])
        try:
            for func in tests:
                name = func.__test_name__
                errors_before = len(CONSOLE_ERRORS)
                try:
                    func(browser)
                    new_errors = CONSOLE_ERRORS[errors_before:]
                    check(not new_errors, f"控制台错误: {new_errors[:3]}")
                    RESULTS.append({"name": name, "status": "passed"})
                    print(f"ok   {name}")
                except Exception as error:  # noqa: BLE001
                    RESULTS.append(
                        {
                            "name": name,
                            "status": "failed",
                            "error": str(error),
                            "traceback": traceback.format_exc(limit=4),
                        }
                    )
                    print(f"FAIL {name}: {error}")
        finally:
            browser.close()

    failed = sum(1 for item in RESULTS if item["status"] == "failed")
    summary = {
        "suite": "browser",
        "url": URL,
        "executedAt": started.isoformat(),
        "passed": len(RESULTS) - failed,
        "failed": failed,
        "total": len(RESULTS),
        "screenshots": SHOTS,
        "consoleErrors": CONSOLE_ERRORS,
        "results": RESULTS,
    }
    (EVIDENCE / "browser-tests.json").write_text(
        json.dumps(summary, ensure_ascii=True, indent=2), encoding="utf-8"
    )
    print(f"\n{len(RESULTS) - failed}/{len(RESULTS)} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
