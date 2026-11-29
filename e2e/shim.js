// Injected into the page before load: window.ethereum that forwards to e2e/test-wallet.mjs
(() => {
  const ls = {};
  window.ethereum = {
    isMetaMask: true,
    async request({ method, params }) {
      const r = await fetch("http://127.0.0.1:8555", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method, params }) });
      const j = await r.json();
      if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
      return j.result;
    },
    on(ev, f) { (ls[ev] ??= []).push(f); },
    removeListener() {},
  };
})();
