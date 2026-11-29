// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {KestrelFactory} from "../src/KestrelFactory.sol";
import {Market} from "../src/KestrelTypes.sol";

/// @notice forge script script/Deploy.s.sol --rpc-url hsk_testnet --broadcast --private-key $DEPLOYER_PK
///         (mainnet: use the web app's Deploy page so the owner signs in MetaMask; no key on disk.)
contract Deploy is Script {
    function market() public view returns (Market memory) {
        if (block.chainid == 177) {
            return Market({
                router: 0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3,
                dexFactory: 0x972cA9D1662F5e029cD18327D29026532E84c742,
                base: 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029, // USDT (6 dp)
                asset: 0xB210D2120d57b758EE163cFfb43e73728c471Cf1, // WHSK
                refFee: 3000
            });
        }
        require(block.chainid == 133, "HSK Chain only");
        return Market({
            router: 0xa6914E66690c6794244B5f66a09eAEbf66254237,
            dexFactory: 0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0,
            base: 0x98B6173A8B7DFc52ce8bc88f1184a918A1CCaa4F, // USDT (18 dp on testnet)
            asset: 0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6, // WHSK
            refFee: 500
        });
    }

    function run() external returns (KestrelFactory f) {
        Market memory m = market();
        vm.startBroadcast();
        f = new KestrelFactory(m);
        vm.stopBroadcast();
        console2.log("KestrelFactory", address(f));
    }
}
