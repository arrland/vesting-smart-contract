import { ethers, network } from "hardhat";
import fs from 'fs';

interface VestingSchedule {
  beneficiary: string;
  originalBeneficiary?: string;
  totalAmount: string;
  cliffDuration: string;
  vestingDuration: string;
  initialReleasePercentage: string;
  vestingIntervalSeconds: string;
}

async function getVestingContract(vestingV1Address: string) {
  return await ethers.getContractAt(
    "VestingMechanism", 
    vestingV1Address
  );
}

async function fetchEvents(vestingV1: any, startBlock: number, endBlock: number, batchSize: number) {
  console.log('Starting to fetch vesting events...');
  const vestingSchedules: VestingSchedule[] = [];
  const transferEvents = new Map<string, string>(); // previousBeneficiary -> newBeneficiary
  const allTransferEvents: any[] = [];
  const allCreationEvents: any[] = [];

  console.log(`Processing blocks from ${startBlock} to ${endBlock} in batches of ${batchSize}`);

  // First, collect all events across all blocks
  for (let fromBlock = startBlock; fromBlock <= endBlock; fromBlock += batchSize) {
    const toBlock = Math.min(fromBlock + batchSize - 1, endBlock);
    console.log(`Processing blocks ${fromBlock} to ${toBlock}`);
    console.log('Fetching creation and transfer events...');

    const [createdEvents, transferredEvents] = await Promise.all([
      vestingV1.queryFilter(
        vestingV1.filters.VestingScheduleCreated(),
        fromBlock,
        toBlock
      ),
      vestingV1.queryFilter(
        vestingV1.filters.VestingOwnershipTransferred(),
        fromBlock,
        toBlock
      )
    ]);

    console.log(`Found ${transferredEvents.length} transfer events in this batch`);
    console.log(`Found ${createdEvents.length} creation events in this batch`);

    allTransferEvents.push(...transferredEvents);
    allCreationEvents.push(...createdEvents);
  }

  // Process all transfer events first
  for (const event of allTransferEvents) {
    transferEvents.set(
      event.args.previousBeneficiary,
      event.args.newBeneficiary
    );
  }

  // Now process all creation events
  for (const event of allCreationEvents) {
    const originalBeneficiary = event.args.beneficiary;
    console.log(`Processing vesting schedule for original beneficiary: ${originalBeneficiary}`);
    
    // Create base schedule object
    const baseSchedule = {
      totalAmount: event.args.totalAmount.toString(),
      cliffDuration: event.args.cliffDuration.toString(),
      vestingDuration: event.args.vestingDuration.toString(),
      initialReleasePercentage: event.args.initialReleasePercentage.toString(),
      vestingIntervalSeconds: event.args.vestingIntervalSeconds.toString(),
      beneficiary: originalBeneficiary  // Add beneficiary directly to base schedule
    };

    // Add original beneficiary schedule
    vestingSchedules.push({ ...baseSchedule });

    // Check if this vesting was transferred
    if (transferEvents.has(originalBeneficiary)) {
      const newBeneficiary = transferEvents.get(originalBeneficiary)!;
      console.log(`Found transfer from ${originalBeneficiary} to ${newBeneficiary}`);
      
      // Add schedule for new beneficiary
      vestingSchedules.push({
        ...baseSchedule,
        beneficiary: newBeneficiary
      });
    }
  }

  console.log(`Finished processing all events. Found ${vestingSchedules.length} total vesting schedules`);
  return {
    schedules: vestingSchedules,
    transferEvents: allTransferEvents
  };
}

async function filterActiveAddresses(vestingV1: any, addresses: Set<string>) {
  console.log('Checking active vesting schedules...');
  const activeAddresses = new Set<string>();

  for (const address of addresses) {
    const details = await vestingV1.getVestingDetails({
      beneficiary: address,
      totalAmount: 0,
      delayInSeconds: 0,
      tgePercent: 0,
      vestingPeriodDays: 0,
      vestingPeriodDurationInSeconds: 0
    });

    if (!await vestingV1.hasTransferredVesting(address)) {
      activeAddresses.add(address);
    }
  }

  return Array.from(activeAddresses);
}

function saveToFile(vestingV1Address: string, schedules: VestingSchedule[], startBlock: number, endBlock: number) {
  fs.writeFileSync(
    `vesting-schedules-${vestingV1Address}-${network.name}.json`,
    JSON.stringify({
      network: network.name,
      totalSchedules: schedules.length,
      vestingSchedules: schedules,
      startBlock,
      endBlock
    }, null, 2)
  );
}

function saveTransfersToCSV(transferEvents: Map<string, string>, vestingV1Address: string) {
  const csvContent = ['Previous Beneficiary,New Beneficiary\n'];
  
  transferEvents.forEach((newBeneficiary, previousBeneficiary) => {
    csvContent.push(`${previousBeneficiary},${newBeneficiary}\n`);
  });

  fs.writeFileSync(
    `vesting-transfers-${vestingV1Address}-${network.name}.csv`,
    csvContent.join('')
  );
}

async function main() {
  // Array of vesting contract addresses to fetch from
  const vestingAddresses = [
   "0xE578B98EA436a905d61dD17E899B44e3b12f951B",   
   //"0x9B5BDfC134F52ec8d76734CA203378819D1E44a1"
  ];

  const BATCH_SIZE = 10000;
  //const startBlock = 17761920;
  const startBlock = 56966382;
                  // 56995687
                  // 57012110
  const endBlock = await ethers.provider.getBlockNumber();

  console.log(`Fetching events from block ${startBlock} to ${endBlock}`);

  // Process each vesting contract
  for (const vestingAddress of vestingAddresses) {
    console.log(`\nProcessing vesting contract: ${vestingAddress}`);
    
    const vestingContract = await getVestingContract(vestingAddress);
    const { schedules, transferEvents: allTransferEvents } = await fetchEvents(vestingContract, startBlock, endBlock, BATCH_SIZE);
    
    // Save the regular JSON file
    saveToFile(vestingAddress, schedules, startBlock, endBlock);

    // Save transfers to CSV
    const transferEvents = new Map<string, string>();
    for (const event of allTransferEvents) {
      transferEvents.set(
        event.args.previousBeneficiary,
        event.args.newBeneficiary
      );
    }
    saveTransfersToCSV(transferEvents, vestingAddress);

    console.log(`Found ${schedules.length} vesting schedules for ${vestingAddress}`);
    console.log(`Saved ${transferEvents.size} transfers to CSV`);
  }
}
// npx hardhat run scripts/getVestingAddresses.ts --network polygon
// npx hardhat run scripts/getVestingAddresses.ts --network amoy
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  }); 