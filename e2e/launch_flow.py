"""E2E on HSK testnet: Launch page -> create vault -> deposit -> live terminal -> chat -> agent trades.
Requires: `vite preview` on :4173 and e2e/test-wallet.mjs on :8555 (throwaway testnet key)."""
import asyncio, sys, re, pathlib
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:4173/"
SHIM = (pathlib.Path(__file__).parent / "shim.js").read_text()
OUT = pathlib.Path("/tmp/e2e"); OUT.mkdir(exist_ok=True)

async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(str(pathlib.Path(__file__).parent / ".profile"), channel="chrome", headless=True, viewport={"width": 1600, "height": 900})
        await ctx.add_init_script(SHIM)
        pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(BASE + "#/launch"); await pg.wait_for_timeout(1500)
        await pg.click("#b-connect"); await pg.wait_for_function("document.querySelector('#w-info').textContent.includes('HSK')", timeout=90000)
        print("connected:", await pg.inner_text("#w-info"))
        await pg.wait_for_timeout(6000)  # owner panel loads the vault list
        has_vault = "vault" in (await pg.inner_text("#c-info"))
        if not has_vault:
            await pg.click("#b-create")
            await pg.wait_for_function("document.querySelector('#c-info').textContent.includes('vault')", timeout=90000)
        print("vault:", await pg.inner_text("#c-info"))
        if not has_vault:
            await pg.fill("#amt", "0.03"); await pg.click("#b-dep")
            await pg.wait_for_function("document.querySelector('#d-info').textContent.includes('deposited')", timeout=90000)
            print("deposit:", await pg.inner_text("#d-info"))
        await pg.screenshot(path=str(OUT / "launch.png"), full_page=True)
        await pg.click("#b-start"); await pg.wait_for_timeout(4000)
        print("mode:", await pg.inner_text("#modepill"))
        await pg.fill("#chatin", "be aggressive, stop loss 3% and check every 15 seconds"); await pg.press("#chatin", "Enter")
        await pg.wait_for_timeout(2500)
        msgs = await pg.locator(".msg.bot").all_inner_texts(); print("copilot:", msgs[-1][:200])
        # let the in-browser agent act for a while
        for i in range(8):
            await pg.wait_for_timeout(15000)
            st = await pg.locator("#stream .dec").first.inner_text()
            print(f"t+{(i+1)*15}s:", st.split("\n")[0:2])
        await pg.fill("#chatin", "how are we doing?"); await pg.press("#chatin", "Enter"); await pg.wait_for_timeout(2000)
        print("pnl:", (await pg.locator(".msg.bot").all_inner_texts())[-1][:300])
        await pg.screenshot(path=str(OUT / "terminal-live.png"), full_page=True)
        print("page errors:", errs[:5])
        await ctx.close()
asyncio.run(main())
