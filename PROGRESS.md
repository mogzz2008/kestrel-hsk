# Kestrel (HSK Chain Horizon, Track 1) — progress checkpoint
Updated: 2026-11-28 21:45 ET

## Done
- Contracts + 37 unit/fuzz tests + 6 fork tests (all pass); CI green (Contracts + Pages workflows).
- Testnet: factory 0x3eAD1D68e92A23b55206C10EfdFe3A508485599a, demo vault 0xeA73719c3cADFB6d0541B99838823b52B4847A79 (Sourcify verified).
- Web app live: https://mogzz2008.github.io/kestrel-hsk/ ; repo https://github.com/mogzz2008/kestrel-hsk
- Background headless agent trading demo vault (agent/state/live.log).
- Real test outputs captured for video: /workspace/video-kit/shots/kestrel-ide/{unit,fork,agent}.out
- Video owner wallet (testnet throwaway) 0x30D6eAe38630FC2c6988e82fA1DBec581aDcB6f6 funded 0.042 HSK; test wallet server on :8556 (/tmp/videowallet.log); judge wallet server :8555.

## In progress
- Demo video: /workspace/video-kit/shots/kestrel.yaml -> samples/kestrel-demo.mp4

## Todo
- Video QA, copy to docs/ + release/YouTube-ready link; commit.
- Self-review vs competitors; mainnet deploy steps (HSK into MetaMask); DoraHacks fields (payout 0xAC4Db6BB568a2bf76bE55a2Bf168c818f9d537b8 goes in BUIDL submission); tracker update; final report.
