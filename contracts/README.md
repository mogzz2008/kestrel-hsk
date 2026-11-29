# Kestrel contracts

- `src/KestrelVault.sol`: non-custodial vault, on-chain mandate, guarded `trade()`, atomic `arbitrage()`, permissionless `triggerStopLoss()`.
- `src/KestrelFactory.sol`: one-click vaults wired to HSKSwap (router, V3 factory, USDT, WHSK, reference fee tier).
- `src/libraries/PriceLib.sol`: pool TWAP tick and quote (port of Uniswap's OracleLibrary, using v4-core `TickMath`/`FullMath`).

```bash
forge test                                   # unit + fuzz
HSK_TESTNET_RPC=https://testnet.hsk.xyz HSK_MAINNET_RPC=https://mainnet.hsk.xyz forge test --mc Fork -vv
forge script script/Deploy.s.sol --rpc-url hsk_testnet --broadcast --private-key $PK
```

`KestrelFactory.flat.sol` is a flattened copy for Remix (solc 0.8.26, EVM cancun, optimizer 200 runs, via-IR).
