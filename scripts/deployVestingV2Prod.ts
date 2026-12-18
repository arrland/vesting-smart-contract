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
  console.log("Deploying VestingMechanismV2 with account:", deployer.address);

  // Production addresses (replace with actual mainnet addresses)
  const MAINNET_TOKEN_ADDRESS = "0x14e5386f47466a463f85d151653e1736c0c50fc3";
  const V1_CONTRACT_ADDRESS = "0xE578B98EA436a905d61dD17E899B44e3b12f951B";   // Add your V1 contract address here

  // Get V1 contract to read its timing parameters
  const VestingMechanism = await ethers.getContractFactory("VestingMechanism");
  const v1Contract = VestingMechanism.attach(V1_CONTRACT_ADDRESS);
  
  // Get timing parameters from V1
  const vestingStartTime = await v1Contract.vestingStartTime();
  const initialClaimTime = await v1Contract.vestingStartTime();//await v1Contract.initialClaimTime();

  console.log("Vesting start time:", vestingStartTime);
  console.log("Initial claim time:", initialClaimTime);

  // Empty merkle root for initial deployment
  const emptyMerkleRoot = ethers.keccak256(ethers.toUtf8Bytes(""));

  // Deploy VestingMechanismV2 with same parameters as V1
  const VestingMechanismV2 = await ethers.getContractFactory("VestingMechanismV2");
  const vestingV2 = await VestingMechanismV2.deploy(
    deployer.address,           // admin
    MAINNET_TOKEN_ADDRESS,      // token
    emptyMerkleRoot,           // merkle root
    vestingStartTime,          // same as V1
    initialClaimTime           // same as V1
  );

  await checkContractDeployed(await vestingV2.getAddress());
  console.log("VestingMechanismV2 deployed to:", await vestingV2.getAddress());

  console.log("Verified timing parameters were set correctly");

  // Set old contract for migration
  const setOldContractTx = await vestingV2.setOldVestingContract(V1_CONTRACT_ADDRESS);
  await setOldContractTx.wait();
  console.log("Old contract set for migration");

  // Verify timing parameters were set correctly
  const deployedInitialClaimTime = await vestingV2.initialClaimTime();
  const deployedVestingStartTime = await vestingV2.vestingStartTime();

  if (deployedInitialClaimTime !== initialClaimTime) {
    throw new Error(`Initial claim time mismatch. Expected ${initialClaimTime}, got ${deployedInitialClaimTime}`);
  }

  if (deployedVestingStartTime !== vestingStartTime) {
    throw new Error(`Vesting start time mismatch. Expected ${vestingStartTime}, got ${deployedVestingStartTime}`);
  }

  // Verify contract on block explorer
  console.log("\nVerifying contract on block explorer...");
  try {
    await run("verify:verify", {
      address: await vestingV2.getAddress(),
      constructorArguments: [
        deployer.address,
        MAINNET_TOKEN_ADDRESS,
        emptyMerkleRoot,
        vestingStartTime,
        initialClaimTime
      ],
      contract: "contracts/VestingMechanismV2.sol:VestingMechanismV2"
    });
    console.log("Contract verification successful");
  } catch (error) {
    console.error("Error verifying contract:", error);
  }

  // Print deployment summary
  console.log("\nDeployment Summary:");
  console.log("-------------------");
  console.log("VestingMechanismV2:", await vestingV2.getAddress());
  console.log("Old Contract (V1):", V1_CONTRACT_ADDRESS);
  console.log("Token Address:", MAINNET_TOKEN_ADDRESS);
  console.log("Admin Address:", deployer.address);
  console.log("Vesting Start Time:", new Date(Number(vestingStartTime) * 1000).toISOString());
  console.log("Initial Claim Time:", new Date(Number(initialClaimTime) * 1000).toISOString());

  // Rest of the code remains the same...
}
// npx hardhat run scripts/deployVestingV2Prod.ts --network polygon
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  }); 