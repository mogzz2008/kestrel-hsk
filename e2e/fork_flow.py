"""Full mainnet flow against a LOCAL anvil fork of HashKey Chain (nothing reaches mainnet).
Page RPC (https://mainnet.hsk.xyz) is rerouted to the fork; window.ethereum talks to e2e/mm-sim.mjs.
usage: python3 e2e/fork_flow.py <dist_dir> <mobile|extension> [--deploy-only]"""
import asyncio, sys, json, pathlib, urllib.request, functools, threading, http.server
from playwright.async_api import async_playwright
DIST, MODE = sys.argv[1], sys.argv[2]
DEPLOY_ONLY = "--deploy-only" in sys.argv
FORK = "http://127.0.0.1:8546"
SHIM = (pathlib.Path(__file__).parent / "shim.js").read_text().replace("127.0.0.1:8555", "127.0.0.1:8565")
UA = {"mobile": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WebView MetaMaskMobile",
      "extension": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"}[MODE]
OUT = pathlib.Path("/tmp/e2e-fork"); OUT.mkdir(exist_ok=True)

def serve(port=4180):
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
    class Q(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    h = functools.partial(Q, directory=DIST)
    s = http.server.ThreadingHTTPServer(("127.0.0.1", port), h); threading.Thread(target=s.serve_forever, daemon=True).start()

def fork_rpc(body: bytes) -> bytes:
    r = urllib.request.Request(FORK, data=body, headers={"content-type": "application/json"})
    return urllib.request.urlopen(r, timeout=60).read()

async def main():
    serve()
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True)
        ctx = await b.new_context(user_agent=UA, viewport={"width": 430 if MODE == "mobile" else 1400, "height": 900})
        await ctx.add_init_script(SHIM)
        async def route(r):
            if r.request.method == "OPTIONS": return await r.fulfill(status=204, headers={"access-control-allow-origin": "*", "access-control-allow-headers": "*"})
            body = await asyncio.to_thread(fork_rpc, r.request.post_data_buffer)
            await r.fulfill(status=200, body=body, headers={"content-type": "application/json", "access-control-allow-origin": "*"})
        await ctx.route("https://mainnet.hsk.xyz/**", route)
        pg = await ctx.new_page()
        pg.on("pageerror", lambda e: print("pageerror", e))
        res = {}
        await pg.goto("http://127.0.0.1:4180/#/deploy"); await pg.wait_for_timeout(1500)
        await pg.click("#b-c")
        await pg.wait_for_function("document.querySelector('#gasinfo').textContent.includes('HSK') || document.querySelector('.toast')", timeout=60000)
        res["connect"] = (await pg.text_content("#gasinfo")).strip()[:160]
        await pg.click("#b-d")
        await pg.wait_for_function("document.querySelector('#dinfo').textContent.includes('✓') || document.querySelector('#derr').textContent.length > 0", timeout=120000)
        res["deploy"] = (await pg.text_content("#dinfo")).strip(); res["deploy_err"] = (await pg.text_content("#derr")).strip()
        await pg.screenshot(path=str(OUT / f"{MODE}-deploy.png"), full_page=True)
        ok = "✓ KestrelFactory" in res["deploy"]
        if ok and not DEPLOY_ONLY:
            await pg.click("text=Create my vault →"); await pg.wait_for_timeout(1200)
            await pg.click("#b-connect"); await pg.wait_for_function("document.querySelector('#w-info').textContent.includes('HSK')", timeout=60000)
            await pg.click("#b-create"); await pg.wait_for_function("document.querySelector('#c-info').textContent.includes('✓ vault')", timeout=120000)
            res["vault"] = (await pg.text_content("#c-info")).strip()
            res["amt_default"] = await pg.input_value("#amt")
            await pg.fill("#amt", "20"); await pg.click("#b-dep")
            await pg.wait_for_function("document.querySelector('#d-info').textContent.includes('✓')", timeout=120000)
            await pg.wait_for_timeout(2000)
            res["deposit"] = (await pg.text_content("#d-info")).strip(); res["owner"] = (await pg.text_content("#m-body")).strip()[:300]
            await pg.screenshot(path=str(OUT / f"{MODE}-launch.png"), full_page=True)
            await pg.click("#b-start")
            for _ in range(10):
                await pg.wait_for_timeout(3000)
                if "LIVE" in ((await pg.text_content("#modepill")) or ""): break
            res["mode"] = (await pg.text_content("#modepill")).strip()
            res["stream"] = (await pg.text_content("#stream")).strip()[:600]
            await pg.screenshot(path=str(OUT / f"{MODE}-terminal.png"), full_page=True)
        print(json.dumps(res, indent=1, ensure_ascii=False))
        await b.close()
asyncio.run(main())
