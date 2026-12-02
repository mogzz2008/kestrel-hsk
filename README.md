<div align="center">

<img src="web/public/favicon.svg" width="72" alt="Kestrel"/>

# Kestrel

**An AI trading agent for HSKSwap that can't break its own rules.**

Atomic fee-tier arbitrage · DEX-vs-market spread trading · stop-loss & take-profit · a chat copilot ·
all from a vault **you** own, with every risk limit enforced **on-chain** on HashKey Chain.

**[Live app](https://mogzz2008.github.io/kestrel-hsk/)** · **[Demo video](https://github.com/mogzz2008/kestrel-hsk/releases/download/v10-demo/kestrel-demo.mp4)** · **[On-chain proof (mainnet)](https://mogzz2008.github.io/kestrel-hsk/#/proof)** · Track 1: AI Agent Trading · HSK Chain Horizon Hackathon (Seoul)

</div>

![Kestrel terminal on HSK Chain mainnet: live vault, HSKSwap vs Gate.io vs APRO oracle, decision stream](docs/img/terminal-mainnet.png)

## The problem

Every trading bot asks you for the same thing: hand over a key and trust that the bot respects its limits.
If the server is compromised, the strategy has a bug, or an LLM gets prompt-injected, those limits are just a promise.

## What Kestrel does

| | |
|---|---|
| **Watches the market** | Every tick it reads all HSKSwap fee tiers (`slot0`, liquidity), quotes full loops through **QuoterV2**, values the vault at the pool **TWAP**, and pulls a reference price: Gate.io HSK/USDT mid, cross-checked against the on-chain **APRO HSK/USD oracle** (`0x86CE…224b`) on mainnet. A spread trade is refused if the two disagree by more than 3%. |
| **Atomic arbitrage** | When two fee tiers disagree, `KestrelVault.arbitrage()` buys on the cheap pool and sells on the rich one **in one transaction**, and reverts unless the vault ends with more USDT than it started with. It cannot lose USDT on an arb, by construction. |
| **Spread trading** | When HSKSwap trades at a discount/premium to the reference beyond your threshold, it buys/sells, sized by signal strength, and exits on **take-profit**, **stop-loss** or convergence. |
| **Risk is on-chain** | Max size per trade (% of NAV), max slippage vs TWAP, max HSK exposure, cooldown, trades/day, a daily-loss gate and a **drawdown circuit breaker** live in the vault. The agent key can only call `trade()` and `arbitrage()`; it can't withdraw, change the mandate or outlive its expiry. |
| **Permissionless stop-loss** | If NAV falls below `highWaterMark × (1 − stopLoss)`, **anyone** can call `triggerStopLoss()`: the agent is locked out and the vault unwinds to USDT at a TWAP-guarded price. You don't have to trust that the bot is still alive. |
| **Verifiable reasoning** | Each trade event carries the `keccak256` hash of the agent's full decision record (prices, thresholds, every risk check) plus a readable memo, so what the UI explains is what the agent committed to. |
| **Chat copilot** | “set stop loss to 3% and trade every 30 seconds”, “max trade 20 USDT”, “be more conservative”, “how are we doing?”, “why did you trade?”, “pause”. The copilot can only change the agent's settings, clamped to hard limits; the vault's mandate is a second, harder cap. Built-in parser works offline; type `/llm <openai-compatible-url> <model> [key]` to plug in any LLM (OpenAI, Groq, OpenRouter, a local Ollama). The model only proposes a whitelisted settings patch, which goes through the same clamps. `/llm off` switches back. |
| **Zero-install** | The agent runs **in your browser tab** with a session key, or headless (`npm run agent`). Create a vault, deposit HSK and start trading from the web app in five steps. No backend. |

### Track 1 checklist

| Track 1 asks for | Kestrel |
|---|---|
| AI agent for automated trading on HSKSwap | Real HSKSwap `SwapRouter02` trades from the vault on testnet and on **mainnet** (factory, vault and first trade below) |
| Monitor markets, analyze on-chain data, identify signals | Fee tiers + QuoterV2 loop search + pool TWAP + CEX reference, every decision logged with pass/fail per rule |
| Execute orders autonomously | Headless runner or in-browser session-key agent; no human click per trade |
| Spot arbitrage and spread opportunities in real time | Atomic cross-fee-tier arbitrage; DEX-vs-reference spread engine |
| Sustained profitability, strict risk controls, stop-loss | Revert-if-unprofitable arb; per-position SL/TP; on-chain size/slippage/exposure/daily-loss limits; drawdown breaker anyone can trip |
| Conversational interface: positions, P&L, size, frequency, risk, assets | Copilot answers positions, P&L, limits and “why”, and changes size, frequency, risk profile, SL/TP and strategies |

## Live on HSK Chain mainnet (chain 177)

Deployed 2026-11-29 (ET) by the owner's own MetaMask on a phone, through the app's **[Deploy page](https://mogzz2008.github.io/kestrel-hsk/#/deploy)** (the owner signs; no key touches a server). Both contracts are **source-verified, exact match**, on Sourcify and Blockscout.

| What | Address / tx |
|---|---|
| `KestrelFactory` (CREATE2 via `0x4e59…956C`, salt `keccak256("kestrel.factory.v1")`) | [`0x0e5c3b45E5B230f26C7096109FCC925773e1035e`](https://hashkey.blockscout.com/address/0x0e5c3b45E5B230f26C7096109FCC925773e1035e) · ✅ [Blockscout verified](https://hsk.blockscout.com/address/0x0e5c3b45E5B230f26C7096109FCC925773e1035e?tab=contract) · ✅ [Sourcify exact match](https://repo.sourcify.dev/177/0x0e5c3b45E5B230f26C7096109FCC925773e1035e) · deploy tx [`0xd15719a6…`](https://hashkey.blockscout.com/tx/0xd15719a6474b6c356c331115237c9283bdead95e46c2fb4a12ec38335adb5ff3) (block 30793812, 1:45 AM ET) |
| `KestrelVault` | [`0xee98e0e77C9B43df65261a8F4809cdAbD478cF40`](https://hashkey.blockscout.com/address/0xee98e0e77C9B43df65261a8F4809cdAbD478cF40) · ✅ [Blockscout verified](https://hsk.blockscout.com/address/0xee98e0e77C9B43df65261a8F4809cdAbD478cF40?tab=contract) · ✅ [Sourcify exact match](https://repo.sourcify.dev/177/0xee98e0e77C9B43df65261a8F4809cdAbD478cF40) · createVault tx [`0xc25c4b5b…`](https://hashkey.blockscout.com/tx/0xc25c4b5b46c557fedbc9dd53f85b10b22c2388de4b6030a6f323a72f7ec9f444) (1:47 AM ET) |
| Deposit: 20 HSK, wrapped to WHSK (≈1.60 USDT at ~0.080 USDT/HSK) | [`0xcfb71b25…`](https://hashkey.blockscout.com/tx/0xcfb71b25b5b27f7ff942069052b556d9c60b2c5cd69543404093753c1d7797b1) (1:49 AM ET) |
| Trade 1: rebalance SELL 2.91 WHSK, signed by the in-browser session key `0xA33a…1BB9` | [`0x80475a1e…`](https://hashkey.blockscout.com/tx/0x80475a1e18bda9327316c69a01fbfcff7fc218f15c36ac5aaeeb84e6f7a92601) (block 30793987, 1:51 AM ET) |
| Trades 2–3: rebalance SELLs, signed by the headless agent key `0xF600…32DC` after the owner rotated the agent | [`0x6008d465…`](https://hashkey.blockscout.com/tx/0x6008d4652e471166cd8680d0b794d49a9876d94cbca057e47fcde65fe4ca4e51) · [`0xaf1d4e72…`](https://hashkey.blockscout.com/tx/0xaf1d4e72a32f72f067d2c0495192baba1dcd7b7df2e4bec5cd4e7879baa5d19d) (2:41–2:42 AM ET) |
| **Trade 4: spread BUY**, the agent's own signal: HSKSwap traded **0.95% below** the Gate.io HSK/USDT mid (APRO HSK/USD agreed with Gate.io within 89 bps), so it bought ≈2.02 WHSK for 0.1623 USDT to wait for convergence. Signed by the headless agent key `0xF600…32DC` | [`0x7efd8f33…`](https://hashkey.blockscout.com/tx/0x7efd8f333f28defc81a3fad36f530b2188a2632fbe847f3154f9200b05029d78) (block 30805343, 8:10 AM ET) |
| Trade 5: a second spread BUY on the same 0.95% discount (≈0.66 WHSK for ≈0.053 USDT), sized down by the exposure cap. Headless agent key `0xF600…32DC` | [`0x79f1f4be…`](https://hashkey.blockscout.com/tx/0x79f1f4be5bf874278926e32eaa77f486eb8f9d7ab7448ffbee944071309c5226) (block 30806599, 8:52 AM ET) |
| Trade 6: a third spread BUY when the discount widened to **1.14%** below the Gate.io mid (≈0.041 WHSK for ≈0.0033 USDT, capped by the remaining exposure room). Headless agent key `0xF600…32DC` | [`0x832ca831…`](https://hashkey.blockscout.com/tx/0x832ca831ecfac072c82e08b272010c70fb30bef5b8e2d85310a8a9556a114af3) (block 30867915, Nov 29, 6:56 PM ET) |
| Trade 7: rebalance SELL 2.905 WHSK (≈0.232 USDT) when cash fell to 29.87% of NAV, under the 30% buffer. Headless agent key `0xF600…32DC` | [`0x31ba6679…`](https://hashkey.blockscout.com/tx/0x31ba66793929e5128ceeabed1c309d350e4d9aee1025e340b9695ab235a31d2f) (block 30875033, Nov 30, 10:53 PM ET) |

**Mainnet, stated plainly:** a small real-money vault (NAV ≈ **1.60 USDT**). **7 autonomous trades: 4 rebalances + 3 spread buys** (`tradeCount()` = 7, NAV 1.6016 USDT, re-checked Dec 2, 6:20 PM ET at block 30953256). The rebalances moved the HSK-only deposit toward a 30% cash buffer. Most of the time the HSKSwap-vs-Gate.io spread sits inside ±10–60 bps, below the ~60 bps round trip through the 0.3% pool, so the agent holds and logs every check; when the gap opened to 95 bps at 8:10 AM ET on Nov 29 and the APRO oracle agreed, it took the spread buys above, plus a small third one when the gap reached 114 bps that evening. There is **one HSKSwap WHSK/USDT pool** on mainnet, so fee-tier arbitrage cannot fire there; it runs on testnet below.
Watch it: [mainnet Terminal](https://mogzz2008.github.io/kestrel-hsk/#/terminal) · [mainnet On-chain proof](https://mogzz2008.github.io/kestrel-hsk/#/proof).

What the [demo video](https://github.com/mogzz2008/kestrel-hsk/releases/download/v10-demo/kestrel-demo.mp4) (2 min 13 s, narrated) shows where: it opens on the **mainnet** Terminal (vault `0xee98…cF40`, NAV ≈1.60 USDT, the trade tape read from chain events), the HSKSwap-vs-Gate.io-vs-APRO signal, the on-chain mandate and the copilot; then the mainnet Proof page, the spread buy `0x7efd8f33…` on Blockscout and the verified source. Only the **launch** segment runs on the **testnet sandbox** (it is labeled "Testnet demo" and creates the testnet vault `0x6268…c34F` with a 0.01 HSK test deposit), followed by the test run and the one-click mainnet Deploy page.

Source: the deployed bytecode was built from git tag [`mainnet-v1`](https://github.com/mogzz2008/kestrel-hsk/tree/mainnet-v1). Later commits only add `forge-lint` annotations (comments) and a remapping; the executable bytecode is byte-identical and only the metadata hash differs.

## Testnet sandbox (chain 133): where the arbitrage runs

| | |
|---|---|
| `KestrelFactory` (Sourcify exact match) | [`0x3eAD1D68e92A23b55206C10EfdFe3A508485599a`](https://testnet-explorer.hskchain.net/address/0x3eAD1D68e92A23b55206C10EfdFe3A508485599a) |
| Public demo `KestrelVault` (Sourcify exact match) | [`0xeA73719c3cADFB6d0541B99838823b52B4847A79`](https://testnet-explorer.hskchain.net/address/0xeA73719c3cADFB6d0541B99838823b52B4847A79) |
| Factory deploy | [`0x3ff120d7…`](https://testnet-explorer.hskchain.net/tx/0x3ff120d70be1528000dcb69ad47d414784ccc66b386fdc392e64b67d86bcbaf5) |
| First agent trade (rebalance sell) | [`0x31f1391b…`](https://testnet-explorer.hskchain.net/tx/0x31f1391b51137d3f490c86d614eabda5226dc17264aca25881d674b2431a9022) |
| First atomic arbitrage (+0.304 USDT) | [`0x722ebd02…`](https://testnet-explorer.hskchain.net/tx/0x722ebd024e8d825559bacbe1e6e2e2e27870f0bf0e9aa83c058d32d287d8bd2a) |
| A vault created end to end from the web app (E2E run) | [`0x795B3e11…026c`](https://testnet-explorer.hskchain.net/address/0x795B3e11AAd0D4ef7Db632fD8B5394381CCE026c) |

The full history (every trade, arbitrage, deposit and mandate change across all vaults) is on the app's **[On-chain proof, testnet view](https://mogzz2008.github.io/kestrel-hsk/#/proof?chain=133)**, read straight from chain logs ([sandbox terminal](https://mogzz2008.github.io/kestrel-hsk/#/terminal?chain=133)).

HSKSwap contracts used: testnet SwapRouter02 `0xa6914E66…4237`, V3 factory `0x2dC2c21D…f3A0`, QuoterV2 `0x73820d9e…a1cC`, USDT `0x98B6173A…aA4F`, WHSK `0xCA8aAceE…ebF6`.
Mainnet (177): SwapRouter02 `0x2c16f75b…D8F3`, V3 factory `0x972cA9D1…c742`, QuoterV2 `0x603f7046…bFDD`, USDT `0xF1B50eD6…9029` (6 dp), WHSK `0xB210D212…1Cf1`, WHSK/USDT 0.3% pool `0x4ff51576…05dC`.

## How it works

```mermaid
flowchart LR
  subgraph Off-chain["Agent (browser tab or headless)"]
    O[Observe<br/>fee tiers · QuoterV2 · TWAP NAV · CEX ref] --> D[Decide<br/>exits → arb → rebalance → spread<br/>deterministic, every rule logged]
    D --> H[Commit<br/>keccak256 decision record]
    C[Copilot chat] -- settings, clamped --> D
  end
  H -- "trade() / arbitrage()<br/>session key, agent role only" --> V
  subgraph On-chain["HashKey Chain"]
    V[KestrelVault<br/>mandate checks · TWAP floor · exposure · daily loss · drawdown floor] --> R[HSKSwap SwapRouter02]
    K[Anyone / keeper] -- "triggerStopLoss() if NAV < floor" --> V
    Own[Owner wallet] -- "deposit · withdraw · mandate · pause · rearm" --> V
  end
```

| Who can do what | Owner wallet | Agent session key | Anyone |
|---|:-:|:-:|:-:|
| Deposit / withdraw | ✓ | ✗ | ✗ |
| Set mandate, fee tiers, rotate agent | ✓ | ✗ | ✗ |
| Trade / arbitrage inside the mandate | ✗ | ✓ until expiry | ✗ |
| Pause (kill switch) | ✓ | ✓ | ✗ |
| Unpause / re-arm | ✓ | ✗ | ✗ |
| Trip the stop-loss breaker | if breached | if breached | if breached |

**Vault checks on every `trade()`**: fee tier whitelisted · cooldown · trades/day · size ≤ `maxTradeBps` of NAV · output ≥ pool-TWAP quote − pool fee − `maxSlippageBps` (the agent's own `minOut` applies if stricter) · after a buy: HSK exposure ≤ `maxAssetBps`, NAV ≥ stop floor, NAV ≥ daily-loss floor. De-risking sells are always allowed (still slippage-guarded).
**On every `arbitrage()`**: both fee tiers whitelisted and different · size ≤ cap · second leg's `amountOutMinimum = baseIn + minProfit`, so the whole transaction reverts unless it profits.

## Tests

```
contracts/  forge test                         37 passed (unit + fuzz, 512 runs each)
contracts/  forge test --mc Fork               6 passed against live HSKSwap
            · testnet: real pools valuation + trade, real atomic arbitrage, breaker not tripped when healthy
            · testnet crash drill: a whale dumps WHSK, TWAP NAV breaks the 3% floor, a random keeper trips + unwinds
            · mainnet: 6-dp USDT valuation of 200 HSK, guarded sell through the real router
web/        npm test (vitest)                  34 passed: strategy, APRO oracle cross-check, copilot parsing & clamping, LLM patch guard rails, wallet tx building, price math
contracts/  forge lint src                     0 warnings (each intentional pattern annotated with its reason)
e2e/        launch_flow.py + live_terminal.py  real MetaMask-style flow on testnet: connect → create vault → deposit
                                               → in-browser agent rebalances and runs 6 atomic arbs (+1.44 USDT)
```

## Run it

```bash
git clone --recursive https://github.com/mogzz2008/kestrel-hsk && cd kestrel-hsk
npm install
npm run web                      # http://localhost:5173

# contracts
cd contracts && forge test && HSK_TESTNET_RPC=https://testnet.hsk.xyz HSK_MAINNET_RPC=https://mainnet.hsk.xyz forge test --mc Fork

# headless agent (testnet). The key only holds the vault's agent role.
AGENT_PK=0x... VAULT=0x... npm run agent
npm run agent:watch              # decide + log, send nothing
```

Deploy a factory yourself: `forge script script/Deploy.s.sol --rpc-url hsk_testnet --broadcast --private-key $PK`, or use the app's Deploy page / Remix with `contracts/KestrelFactory.flat.sol` (solc 0.8.26, cancun, optimizer 200, via-IR).

## Honest limitations

- **Testnet profits are not a mainnet edge.** HSK testnet's two WHSK/USDT pools sit ~43% apart (≈78 vs ≈54 USDT per WHSK) and nobody rebalances them, so the arbitrage is real on-chain but the size of the profit is a testnet artifact. On mainnet there is one HSKSwap WHSK/USDT pool today, so the engine runs the DEX-vs-CEX spread strategy there (cross-checked against APRO). It trades only when the gap clears the round-trip pool fee and APRO agrees, which has happened three times so far (trades 4–6, discounts of 0.95–1.14%); arbitrage fires only when a second tier or route appears.
- Spread trading against a CEX reference is **not risk-free arbitrage**: Kestrel doesn't hedge on the CEX. The stop-loss, exposure cap and breaker exist for that reason.
- The default copilot is a deterministic parser so it works offline with no API key. The optional LLM mode (`/llm …`, key kept in your browser's localStorage) can only propose a whitelisted settings patch (`core/llm.ts` `sanitizePatch` + `clampSettings`); there is no LLM in the trading path by design, and the on-chain mandate caps everything regardless.
- The in-browser session key lives in `localStorage`. It can only trade inside the mandate until it expires, but treat it like a hot key: fund it with gas only.
- Not audited. Start small.

## Repository

```
contracts/src/KestrelVault.sol     the vault: mandate, guarded trade, atomic arbitrage, breaker
contracts/src/KestrelFactory.sol   one-click vaults wired to HSKSwap
contracts/src/libraries/PriceLib   TWAP tick + quote (OracleLibrary port, v4-core TickMath)
contracts/test/                    unit, fuzz, live-fork and crash-drill tests
web/src/core/                      shared agent core: market reader, strategy, copilot, engine, history
web/src/pages/                     Terminal, Launch, On-chain proof, How it works, Deploy
agent/run.ts                       headless runner (same core)
e2e/                               Playwright E2E: testnet test wallet, plus a MetaMask mobile/extension permission simulator on an anvil fork of mainnet
```

MIT © 2026 Mohammad Hoque (team Hoque, BMCC / CUNY)
