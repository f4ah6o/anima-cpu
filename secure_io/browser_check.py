"""Exercise the static viewer with the actual CPU workflow output."""
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
import sys
from playwright.sync_api import sync_playwright, expect

root = Path(sys.argv[1])

server = ThreadingHTTPServer(("127.0.0.1", 0),
    partial(SimpleHTTPRequestHandler, directory="secure_io/viewer"))
Thread(target=server.serve_forever, daemon=True).start()
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome")
    ctx = browser.new_context()
    page = ctx.new_page()
    page.goto(f"http://127.0.0.1:{server.server_port}/", wait_until="networkidle")
    seen = []
    page.on("request", lambda r: seen.append(r.resource_type)
            if r.url.startswith(("https:", "http:")) else None)
    page.on("console", lambda m: seen.append(m.type))
    page.evaluate("""() => {
      window.writes = 0
      for (const [obj, name] of [[Storage.prototype,'setItem'],
        [IDBFactory.prototype,'open'],[CacheStorage.prototype,'open']]) {
        const original = obj[name]
        obj[name] = function(...args) { window.writes++; return original.apply(this,args) }
      }
    }""")
    def show(files):
        page.locator("#files").set_input_files([root / f for f in files])
        page.locator("#key").set_input_files(root / "key")
        page.locator("#open").click()

    if len(sys.argv)>2:
        ctx.set_offline(True)
        page.locator("#write").click()
        page.locator("#positive").fill("green hills, blue sky")
        page.locator("#negative").fill("文字, blur")
        page.locator("#key").set_input_files(root / "key")
        with page.expect_download() as download:
            page.locator("#seal").click()
        download.value.save_as(root / "request")
        expect(page.locator("#positive")).to_have_value("")
        expect(page.locator("#negative")).to_have_value("")
        assert page.evaluate("writes===0 && !localStorage.length && !sessionStorage.length && !document.cookie")
        assert not seen, seen
        browser.close()
        server.shutdown()
        sys.exit(0)
    (root / "duplicate").write_bytes((root / "request").read_bytes())
    for offline in (False, True):
        ctx.set_offline(offline)
        show(["request","response"])
        expect(page.locator("#output")).to_contain_text("green hills, blue sky")
        expect(page.locator("#output")).to_contain_text("文字, blur")
        expect(page.locator("#output img")).to_have_count(1)
        assert page.locator("#output img").evaluate("e=>e.naturalWidth") == 512
        page.locator("#reset").click()
        expect(page.locator("#output")).to_be_empty()
        show(["request","duplicate"])
        expect(page.locator("#status")).to_contain_text("同じ依頼")
        expect(page.locator("#output")).to_be_empty()
        assert page.evaluate("writes===0 && !localStorage.length && !sessionStorage.length && !document.cookie")
        assert not seen, seen
    browser.close()
server.shutdown()
