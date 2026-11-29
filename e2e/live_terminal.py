"""E2E part 2: the in-browser agent trading a funded vault with its session key."""
import asyncio, sys, pathlib
from playwright.async_api import async_playwright
VAULT = sys.argv[1]
SHIM = (pathlib.Path(__file__).parent / "shim.js").read_text()
async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(str(pathlib.Path(__file__).parent / ".profile"), channel="chrome", headless=True, viewport={"width": 1600, "height": 900})
        await ctx.add_init_script(SHIM)
        pg = ctx.pages[0]
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(f"http://localhost:4173/#/terminal?chain=133&vault={VAULT}"); await pg.wait_for_timeout(5000)
        print("mode:", await pg.inner_text("#modepill"))
        await pg.fill("#chatin", "be aggressive and check every 15 seconds"); await pg.press("#chatin", "Enter"); await pg.wait_for_timeout(2000)
        seen = set()
        for i in range(12):
            await pg.wait_for_timeout(12000)
            for t in await pg.locator("#stream .dec .hd").all_inner_texts():
                k = t.replace("\n", " ")[:140]
                if k not in seen: seen.add(k); print(f"[{(i+1)*12}s]", k)
        await pg.fill("#chatin", "how are we doing?"); await pg.press("#chatin", "Enter"); await pg.wait_for_timeout(2000)
        print("pnl:", (await pg.locator(".msg.bot").all_inner_texts())[-1][:300])
        await pg.screenshot(path="/tmp/e2e/terminal-live.png", full_page=True)
        print("page errors:", errs[:5]); await ctx.close()
asyncio.run(main())
