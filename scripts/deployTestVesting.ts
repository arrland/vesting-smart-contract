import { ethers } from "hardhat";
import { network, run } from "hardhat";

async function checkContractDeployed(tokenAddress) {
  let code = await ethers.provider.getCode(tokenAddress);
  
  let count = 0;
  while (code === '0x' && count < 36) {
    console.log("Waiting for contract deployment... for the", count, "time");
    await new Promise(resolve => setTimeout(resolve, 12000));
    code = await ethers.provider.getCode(tokenAddress);
    count++;
  }
  if (code === '0x') {
    throw new Error("Contract deployment failed. No code at the given address after 180 seconds.");
  }
}


async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying contracts with the account:", deployer.address);

  // Deploy a test token first (if needed)
  const TestToken = await ethers.getContractFactory("DummyToken");
  const token = await TestToken.deploy(ethers.parseEther("10000000")); // 1M tokens
  await token.waitForDeployment();
  await checkContractDeployed(await token.getAddress());
  const tokenAddress = await token.getAddress();
  const tokenContract = await ethers.getContractAt("DummyToken", tokenAddress);
  console.log("Test Token deployed to:", tokenAddress);

  // Calculate timestamps
  const vestingStartTime = 1715850900;
  const initialClaimTime = 1715850900;

  // Create a test merkle root (empty for now, will be updated later)
  const MerkleRoot = "0x6eb25bfc4968e30fb798e6db017640891546ab5774d0ba2032a2389052d70c1a"
  const emptyMerkleRoot = ethers.keccak256(ethers.toUtf8Bytes("test"));

  // Deploy VestingMechanism (V1)
  const VestingMechanism = await ethers.getContractFactory("VestingMechanism");
  const vestingV1 = await VestingMechanism.deploy(
    deployer.address, // admin
    tokenContract,    // token
    MerkleRoot, // merkle root
    vestingStartTime,
    initialClaimTime
  );
  const vestingV1Address = await vestingV1.getAddress();
  await checkContractDeployed(vestingV1Address);
  console.log("VestingMechanism (V1) deployed to:", vestingV1Address);

  // Deploy VestingMechanismV2
  // const VestingMechanismV2 = await ethers.getContractFactory("VestingMechanismV2");
  // const vestingV2 = await VestingMechanismV2.deploy(
  //   deployer.address, // admin
  //   tokenAddress,    // token
  //   emptyMerkleRoot, // merkle root
  //   vestingStartTime,
  //   initialClaimTime
  // );
  // await checkContractDeployed(await vestingV2.getAddress());
  // console.log("VestingMechanismV2 deployed to:", await vestingV2.getAddress());

  
  // Transfer some tokens to V1 contract for testing
  const transferAmount = ethers.parseEther("1000000"); // 100k tokens
  const transferTx = await tokenContract.transfer(vestingV1Address, transferAmount);
  await transferTx.wait();
  console.log("Tokens transferred to V1 contract:", ethers.formatEther(transferAmount));


  

  // Print summary
  console.log("\nDeployment Summary:");
  console.log("-------------------");
  console.log("Test Token:", tokenAddress);
  console.log("VestingMechanism (V1):", vestingV1Address);
  // console.log("VestingMechanismV2:", await vestingV2.getAddress());
  console.log("Admin Address:", deployer.address);
  console.log("Vesting Start Time:", new Date(vestingStartTime * 1000).toISOString());
  console.log("Initial Claim Time:", new Date(initialClaimTime * 1000).toISOString());
  console.log("Tokens in V1:", ethers.formatEther(transferAmount));

  // Verify contracts on Etherscan
  if (network.name !== "hardhat") {
    console.log("\nVerifying contracts on Etherscan...");
    try {
      await run("verify:verify", {
        address: await token.getAddress(),
        constructorArguments: [ethers.parseEther("10000000")],
        contract: "contracts/DummyToken.sol:DummyToken"
      });

      await run("verify:verify", {
        address: await vestingV1.getAddress(),
        constructorArguments: [
          deployer.address,
          await token.getAddress(),
          MerkleRoot,
          vestingStartTime,
          initialClaimTime
        ],
        contract: "contracts/VestingMechanism.sol:VestingMechanism"
      });     
    } catch (error) {
      console.error("Error verifying contracts:", error);
    }
  }

  // Save deployment addresses to a file
  const fs = require("fs");
  const deploymentInfo = {
    network: network.name,
    token: tokenAddress,
    vestingV1: vestingV1Address,    
    admin: deployer.address,
    vestingStartTime,
    initialClaimTime,
    deploymentTime: new Date().toISOString()
  };

  fs.writeFileSync(
    `deployments-${network.name}.json`,
    JSON.stringify(deploymentInfo, null, 2)
  );
  console.log("\nDeployment info saved to deployments-" + network.name + ".json");
}
// run the script
// how to run the script: 
// npx hardhat run scripts/deployTestVesting.ts --network amoy
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  }); 