import { defineChain, type Address } from "viem";

export const hskTestnet = defineChain({
  id: 133,
  name: "HashKey Chain Testnet",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } },
  blockExplorers: { default: { name: "HSK Testnet Explorer", url: "https://testnet-explorer.hskchain.net" } },
  testnet: true,
});

export const hskMainnet = defineChain({
  id: 177,
  name: "HashKey Chain",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: { default: { http: ["https://mainnet.hsk.xyz"] } },
  blockExplorers: { default: { name: "HashKey Blockscout", url: "https://hashkey.blockscout.com" } },
});

export interface Deployment {
  chain: typeof hskTestnet | typeof hskMainnet;
  label: string;
  router: Address;
  dexFactory: Address;
  quoter: Address;
  base: { address: Address; symbol: string; decimals: number };
  asset: { address: Address; symbol: string; decimals: number };
  refFee: number;
  fees: number[];
  kestrelFactory?: Address;
  demoVault?: Address;
  fromBlock?: bigint;
}

export const TESTNET: Deployment = {
  chain: hskTestnet,
  label: "HSK Testnet",
  router: "0xa6914E66690c6794244B5f66a09eAEbf66254237",
  dexFactory: "0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0",
  quoter: "0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC",
  base: { address: "0x98B6173A8B7DFc52ce8bc88f1184a918A1CCaa4F", symbol: "USDT", decimals: 18 },
  asset: { address: "0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6", symbol: "WHSK", decimals: 18 },
  refFee: 500,
  fees: [500, 3000],
  kestrelFactory: "0x3eAD1D68e92A23b55206C10EfdFe3A508485599a",
  demoVault: "0xeA73719c3cADFB6d0541B99838823b52B4847A79",
  fromBlock: 36365600n,
};

export const MAINNET: Deployment = {
  chain: hskMainnet,
  label: "HSK Mainnet",
  router: "0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3",
  dexFactory: "0x972cA9D1662F5e029cD18327D29026532E84c742",
  quoter: "0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD",
  base: { address: "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029", symbol: "USDT", decimals: 6 },
  asset: { address: "0xB210D2120d57b758EE163cFfb43e73728c471Cf1", symbol: "WHSK", decimals: 18 },
  refFee: 3000,
  fees: [3000],
  // Deployed 2026-11-29 from 0xAC4D…37b8 via the CREATE2 deployer (tx 0xd15719a6…ff3, block 30793812)
  kestrelFactory: "0x0e5c3b45E5B230f26C7096109FCC925773e1035e",
  demoVault: "0xee98e0e77C9B43df65261a8F4809cdAbD478cF40",
  fromBlock: 30793812n,
};

export const explorerTx = (d: Deployment, h: string) => `${d.chain.blockExplorers.default.url}/tx/${h}`;
export const explorerAddr = (d: Deployment, a: string) => `${d.chain.blockExplorers.default.url}/address/${a}`;
