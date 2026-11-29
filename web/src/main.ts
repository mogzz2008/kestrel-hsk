import "./styles.css";
import { KESTREL_SVG, short } from "./ui/dom";
import { onWallet, wallet } from "./app";
import { renderTerminal } from "./pages/terminal";
import { renderLaunch } from "./pages/launch";
import { renderProof } from "./pages/proof";
import { renderDeploy } from "./pages/deploy";
import { renderHow } from "./pages/how";

type Cleanup = () => void;
let cleanup: Cleanup | null = null;

const routes: Record<string, (root: HTMLElement, q: URLSearchParams) => Cleanup | void> = {
  terminal: renderTerminal, launch: renderLaunch, proof: renderProof, deploy: renderDeploy, how: renderHow,
};

function shell() {
  const app = document.getElementById("app")!;
  app.innerHTML = `
    <nav class="nav">
      <a class="brand" href="#/terminal">${KESTREL_SVG}Kestrel<small>for HSKSwap</small></a>
      <div class="tabs">
        <a href="#/terminal" data-r="terminal">Terminal</a>
        <a href="#/launch" data-r="launch">Launch your agent</a>
        <a href="#/proof" data-r="proof">On-chain proof</a>
        <a href="#/how" data-r="how">How it works</a>
        <a href="#/deploy" data-r="deploy">Deploy</a>
      </div>
      <div class="spacer"></div>
      <span class="pill" id="netpill"><span class="dot"></span>HashKey Chain</span>
      <span class="pill" id="walletpill">wallet: not connected</span>
    </nav>
    <div class="ticker"><div class="track" id="ticker"></div></div>
    <main id="page"></main>
    <div class="foot">Kestrel · built for the HSK Chain Horizon Hackathon (Seoul) · Track 1: AI Agent Trading · MIT licensed ·
      <a href="https://github.com/mogzz2008/kestrel-hsk" target="_blank">GitHub</a></div>`;
  onWallet(() => {
    const p = document.getElementById("walletpill");
    if (p) p.innerHTML = wallet.address ? `<span class="dot"></span>${short(wallet.address)} · chain ${wallet.chainId}` : "wallet: not connected";
  });
}

function route() {
  const [path, qs] = location.hash.replace(/^#\/?/, "").split("?");
  const name = routes[path] ? path : "terminal";
  document.querySelectorAll<HTMLAnchorElement>(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.r === name));
  const swap = () => {
    cleanup?.();
    const root = document.getElementById("page")!;
    root.innerHTML = "";
    window.scrollTo(0, 0);
    root.classList.remove("enter"); void root.offsetWidth; root.classList.add("enter");
    cleanup = (routes[name](root, new URLSearchParams(qs ?? "")) as Cleanup) ?? null;
  };
  const vt = (document as any).startViewTransition;
  if (vt && !first) vt.call(document, swap); else swap();
  first = false;
}
let first = true;

shell();
window.addEventListener("hashchange", route);
route();
