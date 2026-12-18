require("@nomicfoundation/hardhat-ethers"); 
require("@nomiclabs/hardhat-etherscan");
require("@nomicfoundation/hardhat-network-helpers");
require("@nomicfoundation/hardhat-chai-matchers");
require('dotenv').config();
require("@secrez/cryptoenv").parse();

const POLYGONSCAN_API_KEY = process.env.POLYGONSCAN_API_KEY;
const POLYGON_RPC = process.env.POLYGON_RPC;
const POLYGON_AMAY_RPC = process.env.POLYGON_AMAY_RPC;
const PRIVATE_KEY_AMOY = process.env.PRIVATE_KEY_AMOY;



module.exports = {
  networks: {
    hardhat: {
      chainId: 1337
    },
    localhost: {
      url: "http://127.0.0.1:8545"
    },
    // Configuration for the Polygon Mainnet
    polygon: {
      url: POLYGON_RPC,
      accounts: process.env.PRIVATE_KEY_POLYGON ? [process.env.PRIVATE_KEY_POLYGON] : [],
      chainId: 137,
      gasPrice: 50000000000,  // 39 gwei (base)
      maxFeePerGas: 50000000000, // 41.32 gwei (rapid)
      maxPriorityFeePerGas: 26000000000 // 25 gwei (priority from image)
    },
    // Configuration for the Mumbai Testnet
    amoy: {
      url: POLYGON_AMAY_RPC,
      accounts: PRIVATE_KEY_AMOY ? [PRIVATE_KEY_AMOY] : [],
      chainId: 80002
    },
  },
  etherscan: {
    apiKey: POLYGONSCAN_API_KEY,
    customChains: [
      {
        network: "amoy",
        chainId: 80002,
        urls: {
          apiURL: "https://api-amoy.polygonscan.com/api",
          browserURL: "https://amoy.polygonscan.com"
        }
      }
    ],
  },
  solidity: {
    version: "0.8.25",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  paths: {
    artifacts: "./artifacts",
    cache: "./cache",
    sources: "./contracts",
    tests: "./test",
  },
};