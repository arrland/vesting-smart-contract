import { ethers, network } from "hardhat";
import fs from 'fs';
import path from 'path';
import { parse } from 'csv-parse';
import dotenv from 'dotenv';

interface FailedVerification {
  beneficiary: string;
  newBeneficiary?: string;
  expected: any;
  got: any;
  error?: string;
}

interface GasReport {
  transactionHash: string;
  gasUsed: string;
  gasCost: string;
  batchSize: number;
}

async function main() {
  dotenv.config();

  // Get command line arguments and env variables
  const verifyOnly = process.env.VERIFY_ONLY === 'true' || false;
  const simulateOnly = process.env.SIMULATE_ONLY === 'true' || false;
  
  const OLD_VESTING_ADDRESS = "0xE578B98EA436a905d61dD17E899B44e3b12f951B";
  const NEW_VESTING_ADDRESS = "0x9D4EaC50d0B64a8bF5519490F9F3F85A8eDDc68a";

  
  const MERKLE_ROOT = "0x1a7853ec0955ed961c954743622478e728bef94dda0af8ed96cce510ccf47def";
  const BATCH_SIZE = 10;


  // Confirm parameters with user
  console.log("\nPlease confirm the following parameters are correct:");
  console.log("Old Vesting Address:", OLD_VESTING_ADDRESS);
  console.log("New Vesting Address:", NEW_VESTING_ADDRESS); 
  console.log("Merkle Root:", MERKLE_ROOT);
  console.log("\nMode:", simulateOnly ? "SIMULATION" : verifyOnly ? "VERIFY ONLY" : "NORMAL EXECUTION");

  // Prompt for confirmation
  const readline = require('readline').createInterface({
    input: process.stdin,
    output: process.stdout
  });

  const confirmed = await new Promise(resolve => {
    readline.question('\nAre these parameters correct? (y/n): ', answer => {
      readline.close();
      resolve(answer.toLowerCase() === 'y');
    });
  });

  if (!confirmed) {
    console.log("Migration cancelled by user");
    process.exit(0);
  }

  console.log("\nProceeding with migration...\n");

  // Track gas usage
  let totalGasUsed = ethers.parseUnits("0", "wei");
  let totalGasCost = ethers.parseUnits("0", "wei");
  let gasReports: GasReport[] = [];

  // Print current gas prices
  const feeData = await ethers.provider.getFeeData();
  console.log("\nCurrent Gas Prices:");
  console.log("-------------------");
  console.log("Gas Price:", ethers.formatUnits(feeData.gasPrice || 0, "gwei"), "gwei");
  console.log("Max Fee:", ethers.formatUnits(feeData.maxFeePerGas || 0, "gwei"), "gwei");
  console.log("Max Priority Fee:", ethers.formatUnits(feeData.maxPriorityFeePerGas || 0, "gwei"), "gwei");
  console.log("-------------------\n");

  // Connect to contracts
  const oldVesting = await ethers.getContractAt("VestingMechanism", OLD_VESTING_ADDRESS);
  const newVesting = await ethers.getContractAt("VestingMechanismV2", NEW_VESTING_ADDRESS);

  // Read addresses from the source JSON file
  const vestingDataPath = `vesting-schedules-${OLD_VESTING_ADDRESS}-${network.name}.json`;
  const addressesData = JSON.parse(fs.readFileSync(vestingDataPath, 'utf8'));
  const vestingSchedules = addressesData.vestingSchedules;

  // Setup cache file path
  const cacheDir = path.join(__dirname, '../cache');
  const cacheFile = path.join(cacheDir, `migrated-addresses-${NEW_VESTING_ADDRESS}-${network.name}.json`);

  // Create cache directory if it doesn't exist
  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }

  // Load previously migrated addresses from cache
  let migratedAddresses: string[] = [];
  if (fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    migratedAddresses = cached.migratedAddresses;
    console.log(`Loaded ${migratedAddresses.length} previously migrated addresses from cache`);
  }

  migratedAddresses.push(NEW_VESTING_ADDRESS);

  // Filter out already migrated addresses
  const addressesToMigrate = vestingSchedules.filter(
    schedule => !migratedAddresses.includes(schedule.beneficiary)
  );

  console.log(`Total addresses to migrate: ${addressesToMigrate.length}`);
  if (addressesToMigrate.length === 0) {
    console.log("All addresses have been migrated!");
    return;
  }

  // Check if old contract is set
  try {
    const oldContract = await newVesting.oldVestingContract();
    console.log("Old vesting contract address:", oldContract);
    if (oldContract !== OLD_VESTING_ADDRESS) {
      throw new Error("Old vesting contract address mismatch");
    }
  } catch (error) {
    console.error("Error checking old contract:", error);
    throw error;
  }

  // Skip migration if verify-only or simulate-only mode
  if (!verifyOnly && !simulateOnly) {
    // Migrate in smaller batches
    for (let i = 0; i < addressesToMigrate.length; i += BATCH_SIZE) {
      try {
        const batch = addressesToMigrate.slice(i, i + BATCH_SIZE);
        console.log(`\nMigrating batch ${Math.floor(i / BATCH_SIZE) + 1} of ${Math.ceil(addressesToMigrate.length / BATCH_SIZE)}`);
        const migrationParams = batch.map(schedule => {
          // Convert cliff duration to days
          const cliffDurationInDays = Math.floor(schedule.cliffDuration / 86400);
          
          return {
            beneficiary: schedule.beneficiary,
            totalAmount: schedule.totalAmount,
            cliffDuration: schedule.cliffDuration,
            // Only adjust vestingDuration if cliff duration is > 90 days
            vestingDuration: cliffDurationInDays <= 90 
              ? schedule.vestingDuration - schedule.cliffDuration 
              : schedule.vestingDuration,
            initialReleasePercentage: schedule.initialReleasePercentage,
            vestingIntervalSeconds: schedule.vestingIntervalSeconds
          };
        });
        
        try {
          const migrateTx = await newVesting.migrateVestings(migrationParams);
          console.log("Migration transaction hash:", migrateTx.hash);
          const receipt = await migrateTx.wait();
          
          const gasUsed = receipt?.gasUsed ? BigInt(receipt.gasUsed) : BigInt(0);
          const gasPrice = receipt?.effectiveGasPrice ? BigInt(receipt.effectiveGasPrice) : BigInt(0);
          const gasCost = gasUsed * gasPrice;
          
          totalGasUsed = totalGasUsed + gasUsed;
          totalGasCost = totalGasCost + gasCost;
          
          gasReports.push({
            transactionHash: receipt.transactionHash,
            gasUsed: gasUsed.toString(),
            gasCost: ethers.formatEther(gasCost),
            batchSize: batch.length
          });

          console.log(`Gas Used: ${gasUsed.toString()} wei`);
          console.log(`Gas Cost: ${ethers.formatEther(gasCost)} MATIC`);
          console.log(`Average Gas per Address: ${gasUsed / BigInt(batch.length)} wei`);
          
          migratedAddresses.push(...batch.map(s => s.beneficiary));
          console.log(`Migrated ${batch.length} addresses`);
          console.log(`Total migrated addresses: ${migratedAddresses.length}`);
          console.log(`Waiting 3 seconds before next batch...`);
          // Save migrated addresses to cache file
          const cacheData = {
            migratedAddresses: [...new Set(migratedAddresses)], // Remove duplicates
            lastUpdated: new Date().toISOString()
          };
          fs.writeFileSync(cacheFile, JSON.stringify(cacheData, null, 2), 'utf8');
          console.log(`Updated cache file with ${migratedAddresses.length} addresses`);
          await new Promise(resolve => setTimeout(resolve, 2000)); // Wait 2 seconds between batches
        } catch (error: any) {
          if (error.message.includes("Already migrated")) {
            console.log("Some addresses in this batch were already migrated, continuing with next batch...");
            // Add addresses to migratedAddresses anyway since they are confirmed migrated
            migratedAddresses.push(...batch.map(s => s.beneficiary));
            continue;
          }
          throw error; // Re-throw if it's not an "Already migrated" error
        }
      } catch (error) {
        console.error(`\nError migrating batch starting at index ${i}:`, error);
        throw error;
      }
    }

    // Update merkle root after successful migration
    const updateRootTx = await newVesting.updateMerkleRoot(MERKLE_ROOT);
    await updateRootTx.wait();
    console.log("Merkle root updated");
  } else if (simulateOnly) {
    console.log("\nRunning in simulation mode...");
    let totalEstimatedGas = BigInt(0);
    let estimatedReports: { batchSize: number; estimatedGas: bigint }[] = [];
    
    for (let i = 0; i < addressesToMigrate.length; i += BATCH_SIZE) {
      const batch = addressesToMigrate.slice(i, i + BATCH_SIZE);
      //console.log(`\nEstimating batch ${Math.floor(i / BATCH_SIZE) + 1} of ${Math.ceil(addressesToMigrate.length / BATCH_SIZE)}`);
      
      const migrationParams = batch.map(schedule => {
        const cliffDurationInDays = Math.floor(schedule.cliffDuration / 86400);
        return {
          beneficiary: schedule.beneficiary,
          totalAmount: schedule.totalAmount,
          cliffDuration: schedule.cliffDuration,
          vestingDuration: cliffDurationInDays <= 90 
            ? schedule.vestingDuration - schedule.cliffDuration 
            : schedule.vestingDuration,
          initialReleasePercentage: schedule.initialReleasePercentage,
          vestingIntervalSeconds: schedule.vestingIntervalSeconds
        };
      });

      const estimatedGas = await newVesting.migrateVestings.estimateGas(migrationParams);
      totalEstimatedGas = totalEstimatedGas + BigInt(estimatedGas);
      
      estimatedReports.push({
        batchSize: batch.length,
        estimatedGas: estimatedGas
      });

      //console.log(`Batch size: ${batch.length}`);
      //console.log(`Estimated gas: ${estimatedGas.toString()} wei`);
      //console.log(`Average gas per address: ${estimatedGas / BigInt(batch.length)} wei`);
    }

    const gasPrice = feeData.gasPrice || BigInt(0);
    const totalCost = totalEstimatedGas * gasPrice;

    console.log("\nSimulation Results:");
    console.log(`Total Addresses: ${addressesToMigrate.length}`);
    console.log(`Total Estimated Gas: ${totalEstimatedGas.toString()} wei`);
    console.log(`Current Gas Price: ${ethers.formatUnits(gasPrice, "gwei")} gwei`);
    console.log(`Estimated Total Cost: ${ethers.formatUnits(totalCost, "ether")} MATIC`);
    
    // Print batch statistics
    // console.log("\nBatch Statistics:");
    // estimatedReports.forEach((report, index) => {
    //   console.log(`Batch ${index + 1}:`);
    //   console.log(`  Size: ${report.batchSize}`);
    //   console.log(`  Gas: ${report.estimatedGas.toString()} wei`);
    //   console.log(`  Average Gas/Address: ${report.estimatedGas / BigInt(report.batchSize)} wei`);
    // });
  } else {
    console.log("Running in verify-only mode...");
  }

  // Load address transfers if file exists
  let addressTransfers: { [key: string]: string } = {};
  const transfersFileName = `vesting-transfers-${OLD_VESTING_ADDRESS}-${network.name}.csv`;
  if (fs.existsSync(transfersFileName)) {
    const transfersFile = fs.readFileSync(transfersFileName, 'utf-8');
    const transfers = await new Promise((resolve) => {
      parse(transfersFile, { columns: true }, (_, data) => resolve(data));
    }) as any[];
    addressTransfers = transfers.reduce((acc: { [key: string]: string }, row: any) => {
      acc[row['Previous Beneficiary'].toLowerCase()] = row['New Beneficiary'].toLowerCase();
      return acc;
    }, {});
  }

  // Skip verification if in simulation mode
  if (!simulateOnly) {
    console.log("\nVerifying all migrations...");
    let failedVerifications: FailedVerification[] = [];
    
    for (const schedule of addressesToMigrate) {
      try {
        // Check if this address is in the transfers mapping
        const newBeneficiary = addressTransfers[schedule.beneficiary.toLowerCase()];
        const addressToCheck = newBeneficiary || schedule.beneficiary;
        
        const onChainSchedule = await newVesting.getVestingSchedule(addressToCheck);
              
        // Calculate expected vesting duration
        const cliffDurationInDays = Math.floor(schedule.cliffDuration / 86400);
        const expectedVestingDuration = cliffDurationInDays <= 90
          ? schedule.vestingDuration - schedule.cliffDuration 
          : schedule.vestingDuration;

        const expectedSchedule = {
          totalAmount: schedule.totalAmount,
          cliffDuration: schedule.cliffDuration,
          vestingDuration: expectedVestingDuration,
          initialReleasePercentage: schedule.initialReleasePercentage,
          vestingIntervalSeconds: schedule.vestingIntervalSeconds
        };

        // Map array response to object for comparison
        const mappedOnChainSchedule = {
          totalAmount: onChainSchedule[0].toString(),       
          cliffDuration: onChainSchedule[2].toString(),
          vestingDuration: onChainSchedule[3].toString(),
          vestingIntervalSeconds: onChainSchedule[4].toString(),
          initialReleasePercentage: onChainSchedule[6].toString()
        };

        // Verify schedule details
        const isScheduleValid = 
          mappedOnChainSchedule.totalAmount === expectedSchedule.totalAmount.toString() &&
          mappedOnChainSchedule.cliffDuration === expectedSchedule.cliffDuration.toString() &&
          mappedOnChainSchedule.vestingDuration === expectedSchedule.vestingDuration.toString() &&
          mappedOnChainSchedule.initialReleasePercentage === expectedSchedule.initialReleasePercentage.toString() &&
          mappedOnChainSchedule.vestingIntervalSeconds === expectedSchedule.vestingIntervalSeconds.toString();

        if (!isScheduleValid) {
          failedVerifications.push({
            beneficiary: schedule.beneficiary,
            newBeneficiary: newBeneficiary,
            expected: expectedSchedule,
            got: mappedOnChainSchedule
          });
        }
      } catch (error) {
        failedVerifications.push({
          beneficiary: schedule.beneficiary,
          newBeneficiary: addressTransfers[schedule.beneficiary.toLowerCase()],
          expected: undefined,
          got: undefined,
          error: error.message
        });
      }
    }

    if (failedVerifications.length > 0) {
      console.error("\nMigration verification failed for some addresses:");
      failedVerifications.forEach(failure => {
        console.error(`\nBeneficiary: ${failure.beneficiary}`);
        console.error("New Beneficiary: ", failure.newBeneficiary);
        console.error("Expected:", failure.expected);
        console.error("Got:", failure.got);
        if (failure.error) {
          console.error("Error:", failure.error);
        }
      });
      throw new Error("Migration verification failed");
    }

    console.log(`\n✓ Successfully verified all ${addressesToMigrate.length} migrations`);
  }

  // Save final state to cache
  const cacheData = {
    migratedAddresses: [...new Set(migratedAddresses)], // Remove duplicates
    lastUpdated: new Date().toISOString()
  };
  fs.writeFileSync(cacheFile, JSON.stringify(cacheData, null, 2), 'utf8');

  // Print final gas report
  if (gasReports.length > 0) {
    console.log("\nGas Usage Report:");
    gasReports.forEach((report, index) => {
      console.log(`\nTransaction ${index + 1}:`);
      console.log(`Hash: ${report.transactionHash}`);
      console.log(`Batch Size: ${report.batchSize}`);
      console.log(`Gas Used: ${report.gasUsed} wei`);
      console.log(`Cost: ${report.gasCost} MATIC`);
    });
    
    console.log("\nSummary:");
    console.log(`Total Gas Used: ${totalGasUsed.toString()} wei`);
    console.log(`Total Cost: ${ethers.formatEther(totalGasCost)} MATIC`);
    console.log(`Average Gas per Transaction: ${totalGasUsed / BigInt(gasReports.length)} wei`);
  }
}

// how to run this script
// npx hardhat run scripts/migrateVestingSchedules.ts --network polygon
// npx hardhat run scripts/migrateVestingSchedules.ts --network amoy

// For simulation mode
// SIMULATE_ONLY=true npx hardhat run scripts/migrateVestingSchedules.ts --network polygon

// For verify only mode
// VERIFY_ONLY=true npx hardhat run scripts/migrateVestingSchedules.ts --network polygon

// For normal execution
// npx hardhat run scripts/migrateVestingSchedules.ts --network polygon

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  }); 