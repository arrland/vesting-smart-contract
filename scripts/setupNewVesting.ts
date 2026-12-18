import { ethers, network } from "hardhat";
import { MerkleTree } from "merkletreejs";
import keccak256 from 'keccak256';
import fs from 'fs';

async function main() {
  // Get the deployed contract addresses
  const OLD_VESTING_ADDRESS = "0xE578B98EA436a905d61dD17E899B44e3b12f951B";
  const NEW_VESTING_ADDRESS = "0x9D4EaC50d0B64a8bF5519490F9F3F85A8eDDc68a";



  const tokenAddress = "0x14e5386f47466a463f85d151653e1736c0c50fc3";  

  const oldVesting = await ethers.getContractAt("VestingMechanism", OLD_VESTING_ADDRESS);
  const newVesting = await ethers.getContractAt("VestingMechanismV2", NEW_VESTING_ADDRESS);
  
  // Check current KYC requirement status
  const isKycRequired = await oldVesting.kycRequired();
  console.log("Current KYC requirement status:", isKycRequired);

  if (!isKycRequired) {
    console.log("Setting up KYC requirements...");
    const toggleKycTx = await oldVesting.toggleKYCRequirement();
    await toggleKycTx.wait();
    console.log("KYC requirement enabled");
  } else {
    console.log("KYC requirement already enabled, skipping...");
  }

  // Check if new vesting contract is already KYC verified
  const isVerified = await oldVesting.isKYCVerified(NEW_VESTING_ADDRESS);
  if (!isVerified) {
    console.log("Verifying new vesting contract...");
    const whitelistTx = await oldVesting.setKYCVerified(NEW_VESTING_ADDRESS, true);
    await whitelistTx.wait();
    console.log("New vesting contract KYC verified");
  } else {
    console.log("New vesting contract already KYC verified, skipping...");
  }

  // Set old vesting contract address in new contract
  console.log("Setting old vesting contract address...");
  try {
    const setOldVestingTx = await newVesting.setOldVestingContract(OLD_VESTING_ADDRESS);
    await setOldVestingTx.wait();
    console.log("Old vesting contract address set");
  } catch (error) {
    if (error.message.includes("Old contract already set")) {
      console.log("Old vesting contract already set, skipping...");
    } else {
      throw error;
    }
  }

  // Get the token balance in old vesting
  
  const token = await ethers.getContractAt("IERC20", tokenAddress);
  const balance = await token.balanceOf(OLD_VESTING_ADDRESS);
  
  console.log(`Old vesting contract balance: ${ethers.formatEther(balance)} tokens`);

  // Create merkle proof for claiming all tokens
  const claimParams = {
    beneficiary: NEW_VESTING_ADDRESS,
    totalAmount: balance,
    delayInSeconds: 0,
    tgePercent: 100,  // 100% immediate release
    vestingPeriodDays: 0,
    vestingPeriodDurationInSeconds: 1
  };

  // Create leaf using the same method as merkleTreeGenerator.js
  const leaf = ethers.solidityPackedKeccak256(
    ["address", "uint256", "uint256", "uint256", "uint256", "uint256"],
    [
      ethers.getAddress(claimParams.beneficiary),
      claimParams.totalAmount,
      claimParams.delayInSeconds,
      claimParams.tgePercent,
      claimParams.vestingPeriodDays,
      claimParams.vestingPeriodDurationInSeconds
    ]
  );

  // Create merkle tree with single leaf for the new vesting contract
  const leaves = [leaf];
  const tree = new MerkleTree(leaves, keccak256, { sortPairs: true });
  const root = tree.getHexRoot();
  const proof = tree.getHexProof(leaf);

  // Update merkle root in old contract
  console.log("Updating merkle root in old contract...");
  const updateRootTx = await oldVesting.updateMerkleRoot(root);
  await updateRootTx.wait();
  console.log("Merkle root updated");

  // Add debug logs
  console.log("\nClaim Parameters:");
  console.log("Total Amount:", ethers.formatEther(claimParams.totalAmount), "tokens");
  console.log("Merkle Proof:", proof);

  console.log("\nClaiming tokens from old contract...");
  try {
    const claimTx = await newVesting.claimFromOldVesting(
      claimParams.totalAmount,
      proof
    );
    await claimTx.wait();
    console.log("Tokens claimed from old contract");
  } catch (error) {
    console.error("\nError details:");
    console.error("Error name:", error.name);
    console.error("Error message:", error.message);
    throw error;
  }

  // Verify final balances
  const newBalance = await token.balanceOf(NEW_VESTING_ADDRESS);
  console.log(`New vesting contract balance: ${ethers.formatEther(newBalance)} tokens`);
  console.log("\nToken transfer complete! Run migrateVestingSchedules.ts to migrate individual vesting schedules.");
}
// npx hardhat run scripts/setupNewVesting.ts --network polygon
// npx hardhat run scripts/setupNewVesting.ts --network amoy
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  }); 