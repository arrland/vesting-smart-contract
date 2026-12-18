const { expect } = require("chai");
const { ethers } = require("hardhat");
const { generateMerkleTree } = require("./merkleTreeGenerator");

describe("VestingMechanismV2 Migration", function () {
  let oldVesting;
  let newVesting;
  let token;
  let owner;
  let addr1;
  let addr2;
  let merkleTree;
  let merkleRoot;
  let proofs;
  let vestingEntries;

  beforeEach(async function () {
    [owner, addr1, addr2] = await ethers.getSigners();

    // Deploy token
    const Token = await ethers.getContractFactory("DummyToken");
    token = await Token.deploy(owner.address);

    // Create vesting entries with unique combinations
    vestingEntries = [
      {
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        delayInSeconds: 0,
        tgePercent: 10,
        vestingPeriodDays: 365,
        vestingPeriodDurationInSeconds: 86400
      },
      {
        beneficiary: addr2.address,
        totalAmount: ethers.parseEther("2000"),
        delayInSeconds: 0,
        tgePercent: 10,
        vestingPeriodDays: 365,
        vestingPeriodDurationInSeconds: 86400
      }
    ];

    const merkleData = generateMerkleTree(vestingEntries);
    merkleTree = merkleData.tree;
    merkleRoot = merkleData.root;
    proofs = merkleData.proofs;

    const currentTime = Math.floor(Date.now() / 1000);

    // Deploy contracts
    const VestingMechanism = await ethers.getContractFactory("VestingMechanism");
    oldVesting = await VestingMechanism.deploy(
      owner.address,
      await token.getAddress(),
      merkleRoot,
      currentTime,
      currentTime
    );

    const VestingMechanismV2 = await ethers.getContractFactory("VestingMechanismV2");
    newVesting = await VestingMechanismV2.deploy(
      owner.address,
      await token.getAddress(),
      merkleRoot,
      currentTime,
      currentTime
    );

    await newVesting.setOldVestingContract(await oldVesting.getAddress());
    await token.transfer(await oldVesting.getAddress(), ethers.parseEther("10000"));
    //await token.transfer(await newVesting.getAddress(), ethers.parseEther("10000"));
  });

  it("should correctly migrate and handle large vesting schedule values", async function () {
    // Deploy contracts with specific timestamp
    const specificTime = 1715850900;

    vestingEntries = [
      {
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        delayInSeconds: 7776000,
        tgePercent: 10,
        vestingPeriodDays: 300,
        vestingPeriodDurationInSeconds: 1209600
      }
    ];

    const merkleData = generateMerkleTree(vestingEntries);
    const merkleRoot = merkleData.root;
    const proofs = merkleData.proofs;

    console.log("merkleRoot", merkleRoot);
    
    const VestingMechanism = await ethers.getContractFactory("VestingMechanism");
    const oldVestingWithTime = await VestingMechanism.deploy(
      owner.address,
      await token.getAddress(),
      merkleRoot,
      specificTime,
      specificTime
    );

    const VestingMechanismV2 = await ethers.getContractFactory("VestingMechanismV2");
    const newVestingWithTime = await VestingMechanismV2.deploy(
      owner.address,
      await token.getAddress(), 
      merkleRoot,
      specificTime,
      specificTime
    );

    await newVestingWithTime.setOldVestingContract(await oldVestingWithTime.getAddress());
    await token.transfer(await oldVestingWithTime.getAddress(), ethers.parseEther("10000"));

    // Create migration params with the specified values
    const migrationParams = [{
      beneficiary: addr1.address,
      totalAmount: ethers.parseEther("1000"), // 1000000000000000000000
      cliffDuration: 7776000,
      vestingDuration: 25920000,
      initialReleasePercentage: 10,
      vestingIntervalSeconds: 1209600
    }];

    console.log("migrationParams", migrationParams);
    // Setup initial vesting in old contract
    await oldVestingWithTime.connect(addr1).release({
      beneficiary: addr1.address,
      totalAmount: ethers.parseEther("1000"),
      delayInSeconds: 7776000,
      tgePercent: 10,
      vestingPeriodDays: 300, // ~25920000 seconds
      vestingPeriodDurationInSeconds: 1209600
    }, proofs[addr1.address]);

    console.log("release done");
    // Log old vesting details before migration
    const oldDetails = await oldVestingWithTime.getVestingDetails({
      beneficiary: addr1.address,
      totalAmount: ethers.parseEther("1000"),
      delayInSeconds: 7776000,
      tgePercent: 10,
      vestingPeriodDays: 300,
      vestingPeriodDurationInSeconds: 1209600
    });
    
    console.log("Old vesting details:", {
        vestingStart: oldDetails.vestingStart.toString(),
        vestingEnd: oldDetails.vestingEnd.toString(),
        amountClaimable: oldDetails.amountClaimable.toString(),
        amountReleased: oldDetails.amountReleased.toString(),
        amountLeft: oldDetails.amountLeft.toString(),
        hasVestingSchedule: oldDetails.hasVestingSchedule,
        nextReleaseTime: oldDetails.nextReleaseTime.toString()
    });

    // Perform migration
    await newVestingWithTime.migrateVestings(migrationParams);

    // Get schedule after migration
    const schedule = await newVestingWithTime.getVestingSchedule(addr1.address);
    console.log("Migrated schedule:", {
        totalAmount: schedule.totalAmount.toString(),
        amountReleased: schedule.amountReleased.toString(),
        cliffDuration: schedule.cliffDuration.toString(),
        vestingDuration: schedule.vestingDuration.toString(),
        vestingIntervalSeconds: schedule.vestingIntervalSeconds.toString(),
        lastReleaseTime: schedule.lastReleaseTime.toString(),
        initialReleasePercentage: schedule.initialReleasePercentage.toString()
    });

    // This should not throw an overflow error
    const vestingDetails = await newVestingWithTime.getVestingDetails({
      beneficiary: addr1.address,
      totalAmount: ethers.parseEther("1000"),
      delayInSeconds: 7776000,
      tgePercent: 10,
      vestingPeriodDays: 300,
      vestingPeriodDurationInSeconds: 1209600
    });
    
    // Verify we got valid details back
    expect(vestingDetails.hasVestingSchedule).to.be.true;
    expect(vestingDetails.vestingStart).to.not.equal(0);
    expect(vestingDetails.vestingEnd).to.not.equal(0);
  });

  it("should correctly migrate vesting schedules", async function () {
    const migrationParams = [{
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        cliffDuration: BigInt(0),
        vestingDuration: BigInt(365 * 86400),
        initialReleasePercentage: BigInt(10),
        vestingIntervalSeconds: BigInt(86400)
    }];

    // Setup initial vesting in old contract
    await oldVesting.connect(addr1).release(vestingEntries[0], proofs[addr1.address]);

    // Perform migration
    await newVesting.migrateVestings(migrationParams);

    // Verify migration
    const schedule = await newVesting.getVestingSchedule(addr1.address);
    expect(schedule.totalAmount).to.equal(migrationParams[0].totalAmount);
    expect(schedule.cliffDuration).to.equal(migrationParams[0].cliffDuration);
    expect(schedule.vestingDuration).to.equal(migrationParams[0].vestingDuration);
    expect(schedule.initialReleasePercentage).to.equal(migrationParams[0].initialReleasePercentage);
    expect(schedule.vestingIntervalSeconds).to.equal(migrationParams[0].vestingIntervalSeconds);
  });

  it("should not allow migrating the same address twice", async function () {
    const migrationParams = [{
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        cliffDuration: 0,
        vestingDuration: 365 * 86400,
        initialReleasePercentage: 10,
        vestingIntervalSeconds: 86400
    }];

    await oldVesting.connect(addr1).release({
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        delayInSeconds: 0,
        tgePercent: 10,
        vestingPeriodDays: 365,
        vestingPeriodDurationInSeconds: 86400
    }, proofs[addr1.address]);

    await newVesting.migrateVestings(migrationParams);

    await expect(
        newVesting.migrateVestings(migrationParams)
    ).to.be.revertedWithCustomError(newVesting, "MigrationAlreadyDone");
  });

  it("should migrate multiple addresses in a single transaction", async function () {
    const migrationParams = [
        {
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            cliffDuration: 0,
            vestingDuration: 365 * 86400,
            initialReleasePercentage: 10,
            vestingIntervalSeconds: 86400
        },
        {
            beneficiary: addr2.address,
            totalAmount: ethers.parseEther("2000"),
            cliffDuration: 0,
            vestingDuration: 365 * 86400,
            initialReleasePercentage: 10,
            vestingIntervalSeconds: 86400
        }
    ];

    // Setup vesting for both addresses
    for (const addr of [addr1, addr2]) {
        const params = {
            beneficiary: addr.address,
            totalAmount: addr === addr1 ? ethers.parseEther("1000") : ethers.parseEther("2000"),
            delayInSeconds: 0,
            tgePercent: 10,
            vestingPeriodDays: 365,
            vestingPeriodDurationInSeconds: 86400
        };

        await oldVesting.connect(addr).release(params, proofs[addr.address]);
    }

    // Migrate both addresses
    await newVesting.migrateVestings(migrationParams);

    // Verify both migrations
    for (const params of migrationParams) {
        const schedule = await newVesting.getVestingSchedule(params.beneficiary);
        expect(schedule.totalAmount).to.equal(params.totalAmount);
        expect(schedule.cliffDuration).to.equal(params.cliffDuration);
        expect(schedule.vestingDuration).to.equal(params.vestingDuration);
        expect(schedule.initialReleasePercentage).to.equal(params.initialReleasePercentage);
        expect(schedule.vestingIntervalSeconds).to.equal(params.vestingIntervalSeconds);
    }
  });

  it("should handle migration of transferred vesting schedules", async function () {
    // Reset blockchain to a known state
    await ethers.provider.send("hardhat_reset", []);
    
    const currentTime = Math.floor(Date.now() / 1000);
    
    // Deploy fresh contracts for this test
    const Token = await ethers.getContractFactory("DummyToken");
    const newToken = await Token.deploy(owner.address);
    
    const VestingMechanism = await ethers.getContractFactory("VestingMechanism");
    const testOldVesting = await VestingMechanism.deploy(
        owner.address,
        await newToken.getAddress(),
        merkleRoot,
        currentTime,
        currentTime  // initialClaimTime same as currentTime
    );

    const VestingMechanismV2 = await ethers.getContractFactory("VestingMechanismV2");
    const testNewVesting = await VestingMechanismV2.deploy(
        owner.address,
        await newToken.getAddress(),
        merkleRoot,
        currentTime,
        currentTime  // initialClaimTime same as currentTime
    );    

    await testNewVesting.setOldVestingContract(await testOldVesting.getAddress());
    await newToken.transfer(await testOldVesting.getAddress(), ethers.parseEther("10000"));

    // Set block timestamp to after initialClaimTime
    await ethers.provider.send("evm_setNextBlockTimestamp", [currentTime + 1]);
    await ethers.provider.send("evm_mine");

    const params = {
        beneficiary: addr2.address,
        totalAmount: ethers.parseEther("2000"),
        delayInSeconds: 0,
        tgePercent: 10,
        vestingPeriodDays: 365,
        vestingPeriodDurationInSeconds: 86400
    };

    // Create initial vesting for addr2
    await testOldVesting.connect(addr2).release(params, proofs[addr2.address]);
    
    // Advance time by one day
    await ethers.provider.send("evm_setNextBlockTimestamp", [currentTime + 86400]);
    await ethers.provider.send("evm_mine");
    
    // Transfer ownership to addr1
    await testOldVesting.connect(addr2).transferVestingOwnership(addr1.address);
    
    const migrationParams = [
        {
            beneficiary: addr2.address,
            totalAmount: ethers.parseEther("2000"),
            cliffDuration: 0,
            vestingDuration: 365 * 86400,
            initialReleasePercentage: 10,
            vestingIntervalSeconds: 86400
        }
    ];

    await testNewVesting.migrateVestings(migrationParams);

    // Check if the original beneficiary is marked as transferred
    expect(await testNewVesting.hasTransferredVesting(addr2.address)).to.be.true;
  });

  it("should not migrate addresses without vesting schedules", async function () {
    const migrationParams = [{
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        cliffDuration: 0,
        vestingDuration: 365 * 86400,
        initialReleasePercentage: 10,
        vestingIntervalSeconds: 86400
    }];

    await newVesting.migrateVestings(migrationParams);

    const params = {
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        delayInSeconds: 0,
        tgePercent: 10,
        vestingPeriodDays: 365,
        vestingPeriodDurationInSeconds: 86400
    };
    
    const details = await newVesting.getVestingDetails(params);
    expect(details.hasVestingSchedule).to.be.false;
  });

  describe("Migration Specific Features", function () {
    it("should maintain correct vesting schedule parameters after migration", async function () {
        const migrationParams = [{
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            cliffDuration: 0,
            vestingDuration: 365 * 86400,
            initialReleasePercentage: 10,
            vestingIntervalSeconds: 86400
        }];

        await oldVesting.connect(addr1).release({
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            delayInSeconds: 0,
            tgePercent: 10,
            vestingPeriodDays: 365,
            vestingPeriodDurationInSeconds: 86400
        }, proofs[addr1.address]);

        await newVesting.migrateVestings(migrationParams);

        const schedule = await newVesting.getVestingSchedule(addr1.address);
        expect(schedule.totalAmount).to.equal(migrationParams[0].totalAmount);
        expect(schedule.vestingDuration).to.equal(migrationParams[0].vestingDuration);
    });

    it("should preserve KYC status during migration", async function () {
        await oldVesting.connect(owner).toggleKYCRequirement();
        await newVesting.connect(owner).toggleKYCRequirement();
        await oldVesting.connect(owner).setKYCVerified(addr1.address, true);
        await newVesting.connect(owner).setKYCVerified(addr1.address, true);

        const migrationParams = [{
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            cliffDuration: 0,
            vestingDuration: 365 * 86400,
            initialReleasePercentage: 10,
            vestingIntervalSeconds: 86400
        }];

        await oldVesting.connect(addr1).release({
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            delayInSeconds: 0,
            tgePercent: 10,
            vestingPeriodDays: 365,
            vestingPeriodDurationInSeconds: 86400
        }, proofs[addr1.address]);

        await newVesting.migrateVestings(migrationParams);
        expect(await newVesting.isKYCVerified(addr1.address)).to.be.true;
    });

    it("should handle migration of multiple vesting schedules with different parameters", async function () {
        // Use the original vestingEntries from beforeEach
        // Setup initial vesting for both addresses
        for (const addr of [addr1, addr2]) {
            const params = {
                beneficiary: addr.address,
                totalAmount: addr === addr1 ? ethers.parseEther("1000") : ethers.parseEther("2000"),
                delayInSeconds: 0,
                tgePercent: 10,
                vestingPeriodDays: 365,
                vestingPeriodDurationInSeconds: 86400
            };

            await oldVesting.connect(addr).release(params, proofs[addr.address]);
        }

        const migrationParams = [
            {
                beneficiary: addr1.address,
                totalAmount: ethers.parseEther("1000"),
                cliffDuration: 0,
                vestingDuration: 365 * 86400,
                initialReleasePercentage: 10,
                vestingIntervalSeconds: 86400
            },
            {
                beneficiary: addr2.address,
                totalAmount: ethers.parseEther("2000"),
                cliffDuration: 86400,
                vestingDuration: 180 * 86400,
                initialReleasePercentage: 20,
                vestingIntervalSeconds: 86400
            }
        ];

        await newVesting.migrateVestings(migrationParams);

        // Verify migrations
        for (const params of migrationParams) {
            const schedule = await newVesting.getVestingSchedule(params.beneficiary);
            expect(schedule.totalAmount).to.equal(params.totalAmount);
            expect(schedule.vestingDuration).to.equal(params.vestingDuration);
            expect(schedule.initialReleasePercentage).to.equal(params.initialReleasePercentage);
        }
    });

    it("should correctly migrate vesting schedules with ongoing claims", async function () {
        const migrationParams = [{
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            cliffDuration: 0,
            vestingDuration: 365 * 86400,
            initialReleasePercentage: 10,
            vestingIntervalSeconds: 86400
        }];

        await oldVesting.connect(addr1).release({
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            delayInSeconds: 0,
            tgePercent: 10,
            vestingPeriodDays: 365,
            vestingPeriodDurationInSeconds: 86400
        }, proofs[addr1.address]);

        await ethers.provider.send("evm_increaseTime", [86400 * 30]);
        await ethers.provider.send("evm_mine");

        await newVesting.migrateVestings(migrationParams);
        const schedule = await newVesting.getVestingSchedule(addr1.address);
        expect(schedule.totalAmount).to.equal(migrationParams[0].totalAmount);
    });

    it("should handle migration of vesting schedules with different claim periods", async function () {
        const weeklyInterval = 86400 * 7; // 7 days in seconds
        const newParams = {
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            delayInSeconds: 0,
            tgePercent: 10,
            vestingPeriodDays: 365,
            vestingPeriodDurationInSeconds: weeklyInterval // Weekly claims
        };

        const merkleData = generateMerkleTree([newParams]);
        const currentTime = Math.floor(Date.now() / 1000);

        // Deploy new contracts with the new merkle root
        const VestingMechanism = await ethers.getContractFactory("VestingMechanism");
        const newOldVesting = await VestingMechanism.deploy(
            owner.address,
            await token.getAddress(),
            merkleData.root,
            currentTime,
            currentTime
        );

        const VestingMechanismV2 = await ethers.getContractFactory("VestingMechanismV2");
        const newNewVesting = await VestingMechanismV2.deploy(
            owner.address,
            await token.getAddress(),
            merkleData.root,
            currentTime,
            currentTime
        );

        await newNewVesting.setOldVestingContract(await newOldVesting.getAddress());
        await token.transfer(await newOldVesting.getAddress(), ethers.parseEther("10000"));
        await token.transfer(await newNewVesting.getAddress(), ethers.parseEther("10000"));

        // Create vesting schedule with weekly interval
        await newOldVesting.connect(addr1).release(newParams, merkleData.proofs[addr1.address]);
        
        // Migrate the schedule
        const migrationParams = [{
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            cliffDuration: 0,
            vestingDuration: 365 * 86400,
            initialReleasePercentage: 10,
            vestingIntervalSeconds: weeklyInterval
        }];

        await newNewVesting.migrateVestings(migrationParams);

        const schedule = await newNewVesting.getVestingSchedule(addr1.address);
        expect(schedule.vestingIntervalSeconds).to.equal(weeklyInterval);
    });
  });

  describe("Post-Migration Operations", function () {
    it("should allow continued vesting claims after migration", async function () {
        const migrationParams = [{
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            cliffDuration: 0,
            vestingDuration: 365 * 86400,
            initialReleasePercentage: 10,
            vestingIntervalSeconds: 86400
        }];

        // Setup initial vesting in old contract
        await oldVesting.connect(addr1).release({
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            delayInSeconds: 0,
            tgePercent: 10,
            vestingPeriodDays: 365,
            vestingPeriodDurationInSeconds: 86400
        }, proofs[addr1.address]);

        // Ensure new contract has enough tokens
        await token.connect(owner).transfer(
            await newVesting.getAddress(),
            ethers.parseEther("1000")
        );

        // Ensure some time has passed for tokens to vest
        await ethers.provider.send("evm_increaseTime", [86400 * 30]); // 30 days
        await ethers.provider.send("evm_mine");

        await newVesting.migrateVestings(migrationParams);

        // Additional time for new vesting period
        await ethers.provider.send("evm_increaseTime", [86400 * 30]); // another 30 days
        await ethers.provider.send("evm_mine");

        const releaseParams = {
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            delayInSeconds: 0,
            tgePercent: 10,
            vestingPeriodDays: 365,
            vestingPeriodDurationInSeconds: 86400
        };

        await expect(newVesting.connect(addr1).release(releaseParams, proofs[addr1.address]))
            .to.emit(newVesting, "TokensReleased");
    });

    it("should maintain correct vesting schedule end time after migration", async function () {
        const params = {
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            delayInSeconds: 0,
            tgePercent: 10,
            vestingPeriodDays: 365,
            vestingPeriodDurationInSeconds: 86400
        };

        await oldVesting.connect(addr1).release(params, proofs[addr1.address]);

        const migrationParams = [{
            beneficiary: addr1.address,
            totalAmount: ethers.parseEther("1000"),
            cliffDuration: 0,
            vestingDuration: 365 * 86400,
            initialReleasePercentage: 10,
            vestingIntervalSeconds: 86400
        }];

        await newVesting.migrateVestings(migrationParams);

        const oldDetails = await oldVesting.getVestingDetails(params);
        const newDetails = await newVesting.getVestingDetails(params);
        expect(newDetails.vestingEnd).to.equal(oldDetails.vestingEnd);
    });
  });

  describe("Token Management", function () {
    it("should allow admin to claim tokens from old contract", async function () {        
        const oldVestingAddress = await oldVesting.getAddress();
        const newVestingAddress = await newVesting.getAddress();

        // Get initial balance
        const initialBalanceOld = await token.balanceOf(oldVestingAddress);
        
        // Create leaf for claiming all tokens
        const claimParams = {
            beneficiary: newVestingAddress,
            totalAmount: initialBalanceOld,
            delayInSeconds: 0,
            tgePercent: 100,  // 100% immediate release
            vestingPeriodDays: 0,
            vestingPeriodDurationInSeconds: 1
        };
        
        // Generate merkle tree with single leaf for the new vesting contract
        const merkleData = generateMerkleTree([claimParams]);      
        // Update merkle root in old contract
        await oldVesting.connect(owner).updateMerkleRoot(merkleData.root);        

        // Verify the balance before claiming
        const oldBalance = await token.balanceOf(oldVestingAddress);
        expect(oldBalance).to.equal(initialBalanceOld);

        // Now try to claim the tokens
        const tx = await newVesting.claimFromOldVesting(
            initialBalanceOld,
            merkleData.proofs[newVestingAddress]
        );
        const receipt = await tx.wait();

        // Verify the tokens were transferred (should include initial balance)
        const newBalance = await token.balanceOf(newVestingAddress);        
        expect(newBalance).to.equal(initialBalanceOld);
    });

    it("should not allow claiming tokens after migration is done", async function () {
      await newVesting.setMigrationDone();
      
      await expect(
        newVesting.claimFromOldVesting(ethers.parseEther("1000"), [])
      ).to.be.revertedWithCustomError(newVesting, "MigrationAlreadyDone");
    });
  });

  describe("Role Management", function () {
    it("should only allow admin to migrate vestings", async function () {
      const migrationParams = [{
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        cliffDuration: 0,
        vestingDuration: 365 * 86400,
        initialReleasePercentage: 10,
        vestingIntervalSeconds: 86400
      }];

      await expect(
        newVesting.connect(addr1).migrateVestings(migrationParams)
      ).to.be.reverted;
    });

    it("should only allow admin to set migration done", async function () {
      await expect(
        newVesting.connect(addr1).setMigrationDone()
      ).to.be.reverted;
    });

    it("should only allow admin to set old vesting contract", async function () {
      const oldVestingAddress = await oldVesting.getAddress();
      await expect(
        newVesting.connect(addr1).setOldVestingContract(oldVestingAddress)
      ).to.be.reverted;
    });
  });

  describe("Error Cases", function () {
    it("should fail migration if old contract is not set", async function () {
      const newVestingWithoutOld = await deployNewVesting();
      
      const migrationParams = [{
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        cliffDuration: 0,
        vestingDuration: 365 * 86400,
        initialReleasePercentage: 10,
        vestingIntervalSeconds: 86400
      }];

      await expect(
        newVestingWithoutOld.migrateVestings(migrationParams)
      ).to.be.revertedWith("Old contract not set");
    });

    it("should fail to set zero address as old contract", async function () {
      await expect(
        newVesting.setOldVestingContract(ethers.ZeroAddress)
      ).to.be.revertedWith("Invalid old contract address");
    });
  });

  describe("Edge Cases", function () {
    it("should handle migration of schedule with zero initial release", async function () {
      // Create specific merkle tree for this test
      const zeroReleaseEntry = {
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        delayInSeconds: 0,
        tgePercent: 0,
        vestingPeriodDays: 365,
        vestingPeriodDurationInSeconds: 86400
      };
      
      const merkleData = generateMerkleTree([zeroReleaseEntry]);
      const currentTime = Math.floor(Date.now() / 1000);

      // Deploy new contracts with the specific merkle root
      const VestingMechanism = await ethers.getContractFactory("VestingMechanism");
      const testOldVesting = await VestingMechanism.deploy(
        owner.address,
        await token.getAddress(),
        merkleData.root,
        currentTime,
        currentTime
      );

      const VestingMechanismV2 = await ethers.getContractFactory("VestingMechanismV2");
      const testNewVesting = await VestingMechanismV2.deploy(
        owner.address,
        await token.getAddress(),
        merkleData.root,
        currentTime,
        currentTime
      );

      await testNewVesting.setOldVestingContract(await testOldVesting.getAddress());
      await token.transfer(await testOldVesting.getAddress(), ethers.parseEther("10000"));
      await token.transfer(await testNewVesting.getAddress(), ethers.parseEther("10000"));

      await testOldVesting.connect(addr1).release(zeroReleaseEntry, merkleData.proofs[addr1.address]);

      const migrationParams = [{
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        cliffDuration: 0,
        vestingDuration: 365 * 86400,
        initialReleasePercentage: 0,
        vestingIntervalSeconds: 86400
      }];

      await testNewVesting.migrateVestings(migrationParams);
      const schedule = await testNewVesting.getVestingSchedule(addr1.address);
      expect(schedule.initialReleasePercentage).to.equal(0);
    });

    it("should handle migration of schedule with maximum vesting duration", async function () {
      const maxDuration = 365 * 10 * 86400; // 10 years
      
      // Create specific merkle tree for this test
      const longDurationEntry = {
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        delayInSeconds: 0,
        tgePercent: 10,
        vestingPeriodDays: 365 * 10,
        vestingPeriodDurationInSeconds: 86400
      };
      
      const merkleData = generateMerkleTree([longDurationEntry]);
      const currentTime = Math.floor(Date.now() / 1000);

      // Deploy new contracts with the specific merkle root
      const VestingMechanism = await ethers.getContractFactory("VestingMechanism");
      const testOldVesting = await VestingMechanism.deploy(
        owner.address,
        await token.getAddress(),
        merkleData.root,
        currentTime,
        currentTime
      );

      const VestingMechanismV2 = await ethers.getContractFactory("VestingMechanismV2");
      const testNewVesting = await VestingMechanismV2.deploy(
        owner.address,
        await token.getAddress(),
        merkleData.root,
        currentTime,
        currentTime
      );

      await testNewVesting.setOldVestingContract(await testOldVesting.getAddress());
      await token.transfer(await testOldVesting.getAddress(), ethers.parseEther("10000"));
      await token.transfer(await testNewVesting.getAddress(), ethers.parseEther("10000"));

      await testOldVesting.connect(addr1).release(longDurationEntry, merkleData.proofs[addr1.address]);

      const migrationParams = [{
        beneficiary: addr1.address,
        totalAmount: ethers.parseEther("1000"),
        cliffDuration: 0,
        vestingDuration: maxDuration,
        initialReleasePercentage: 10,
        vestingIntervalSeconds: 86400
      }];

      await testNewVesting.migrateVestings(migrationParams);
      const schedule = await testNewVesting.getVestingSchedule(addr1.address);
      expect(schedule.vestingDuration).to.equal(maxDuration);
    });
  });

  // Helper functions at the end
  async function advanceTimeByOneDay() {
    await ethers.provider.send("evm_increaseTime", [86401]); // 86400 seconds in a day + 1 second
    await ethers.provider.send("evm_mine");
  }

  async function advanceTimeToVestingPeriodEnd(address) {
    const vestingParams = await getVestingParamsFromAddress(address);
    const currentBlock = await ethers.provider.getBlock('latest');
    const currentTime = BigInt(currentBlock.timestamp);
    const vestingStartTime = BigInt(await vestingMechanism.vestingStartTime());
    const vestingPeriodEnd = BigInt(vestingParams.delayInSeconds) + (BigInt(vestingParams.vestingPeriodDays) * BigInt(86400)) + vestingStartTime;
    const timeToAdvance = vestingPeriodEnd - currentTime + BigInt(1); // Adding 1 to ensure we are past the end
    if (timeToAdvance > 0) {
      await ethers.provider.send("evm_increaseTime", [Number(timeToAdvance)]);
      await ethers.provider.send("evm_mine");
    }
  }

  async function advanceTimeTo(targetTimestamp) {
    const currentBlock = await ethers.provider.getBlock('latest');
    const currentTime = currentBlock.timestamp;
    const timeToAdvance = targetTimestamp - currentTime;
    if (timeToAdvance > 0) {
      await ethers.provider.send("evm_increaseTime", [timeToAdvance]);
      await ethers.provider.send("evm_mine");
    }
  }

  async function getNextDayTimestamp() {
    const latestBlock = await ethers.provider.getBlock('latest');
    return latestBlock.timestamp + 86400; // Next day
  }

  function getEmptyVestingParams(address) {
    return {
      beneficiary: address,
      totalAmount: 0,
      delayInSeconds: 0,
      tgePercent: 0,
      vestingPeriodDays: 0,
      vestingPeriodDurationInSeconds: 0
    };
  }

  async function getVestingParamsFromAddress(address) {
    const vestingEntry = vestingEntries.find(entry => entry.beneficiary === address);
    if (!vestingEntry) {
      throw new Error(`Vesting entry not found for address: ${address}`);
    }
    return vestingEntry;
  }

  // Helper function to deploy new vesting contract
  async function deployNewVesting() {
    const VestingMechanismV2 = await ethers.getContractFactory("VestingMechanismV2");
    const currentTime = Math.floor(Date.now() / 1000);
    return await VestingMechanismV2.deploy(
      owner.address,
      await token.getAddress(),
      merkleRoot,
      currentTime,
      currentTime
    );
  }
});
