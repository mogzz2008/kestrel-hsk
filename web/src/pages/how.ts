export function renderHow(root: HTMLElement) {
  root.innerHTML = `
  <section class="hero" style="grid-template-columns:1fr"><div>
    <h1>How Kestrel <em>thinks</em>, and what stops it.</h1>
    <p>Two layers. A fast, explainable decision engine off-chain, and a vault on-chain that only lets it do what you allowed.
    The copilot (chat) can change the agent's settings, never the vault's mandate.</p>
  </div></section>
  <div class="flow">
    <div class="card"><div class="ic">📡</div><h4>1 · Observe</h4><p>Every tick: all HSKSwap fee tiers (slot0, liquidity), QuoterV2 loop quotes, the vault's TWAP NAV, and an off-chain reference (Gate.io mid on mainnet, pool EMA on testnet).</p></div>
    <div class="card"><div class="ic">🧠</div><h4>2 · Decide</h4><p>Exits first (stop-loss, take-profit), then atomic arbitrage, cash rebalancing, then spread/mean-reversion entries. Deterministic, with every rule's pass/fail logged.</p></div>
    <div class="card"><div class="ic">#️⃣</div><h4>3 · Commit</h4><p>The full decision record is hashed (keccak256) and the hash + a memo go into the trade transaction's event, so the reasoning is pinned on-chain.</p></div>
    <div class="card"><div class="ic">🛡️</div><h4>4 · Vault checks</h4><p>Size ≤ % of NAV, output ≥ TWAP−fee−slippage, cooldown, trades/day, exposure cap, daily loss and the drawdown floor. Fail any and it reverts.</p></div>
    <div class="card"><div class="ic">⚡</div><h4>5 · Settle</h4><p>HSKSwap SwapRouter02 executes. Arbitrage runs both legs in one tx and reverts unless the vault ends with more USDT.</p></div>
  </div>
  <div class="grid how2" style="gap:18px">
    <div class="card"><h3>Who can do what</h3><table class="cmp">
      <tr><th></th><th>Owner wallet</th><th>Agent session key</th><th>Anyone</th></tr>
      <tr><td>Deposit / withdraw</td><td>✓</td><td>✗</td><td>✗</td></tr>
      <tr><td>Set mandate, fee tiers</td><td>✓</td><td>✗</td><td>✗</td></tr>
      <tr><td>Trade / arbitrage (inside mandate)</td><td>✗</td><td>✓ until expiry</td><td>✗</td></tr>
      <tr><td>Pause (kill switch)</td><td>✓</td><td>✓</td><td>✗</td></tr>
      <tr><td>Unpause / re-arm</td><td>✓</td><td>✗</td><td>✗</td></tr>
      <tr><td>Trip the stop-loss breaker</td><td>✓ if breached</td><td>✓ if breached</td><td>✓ if breached</td></tr>
    </table></div>
    <div class="card"><h3>Track 1 checklist</h3><table class="cmp">
      <tr><td>Monitors markets, analyzes on-chain data</td><td>all fee tiers + QuoterV2 + TWAP + CEX reference</td></tr>
      <tr><td>Identifies signals, executes autonomously</td><td>headless runner or in-browser agent, real HSKSwap txs</td></tr>
      <tr><td>Arbitrage &amp; spread in real time</td><td>atomic fee-tier arb · DEX-vs-reference spread engine</td></tr>
      <tr><td>Strict risk controls, stop-loss</td><td>on-chain mandate + per-position SL/TP + drawdown breaker</td></tr>
      <tr><td>Conversational interface</td><td>copilot: positions, P&amp;L, “why”, size, frequency, risk, target</td></tr>
      <tr><td>Built on HSK Chain</td><td>live on mainnet (verified vault, trading on its own) and testnet; one-click mainnet deploy from the browser</td></tr>
    </table></div>
  </div>`;
}
