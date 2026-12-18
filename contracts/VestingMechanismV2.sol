// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import "./MerkleTree.sol";
import "./KYCVerification.sol";


struct ReleaseParams {
    address beneficiary;
    uint256 totalAmount;
    uint256 delayInSeconds;
    uint256 tgePercent;   
    uint256 vestingPeriodDays;             
    uint256 vestingPeriodDurationInSeconds;
}

// Move interface outside the contract
interface IVestingMechanism {
    function getVestingDetails(ReleaseParams calldata params) external view returns (
        uint256 vestingStart,
        uint256 vestingEnd,
        uint256 amountClaimable,
        uint256 amountReleased,
        uint256 amountLeft,
        bool hasVestingSchedule,
        uint256 nextReleaseTime,
        bool isClaimable
    );
    function hasTransferredVesting(address beneficiary) external view returns (bool);
    function release(ReleaseParams calldata params, bytes32[] memory proof) external;
}

error NoVestingSchedule();
error TokenAddressZero();
error InvalidProof();
error ReleaseTimeNotReached();
error NoTokensDue();
error TGEStartTimestampMustBePositive();
error NewBeneficiaryIsZeroAddress();
error CallerHasNoVestingSchedule();
error NewBeneficiaryAlreadyHasVestingSchedule();
error BeneficiaryNotKYCVerified();
error AllTokensWereClaimed();
error VestingStartTimeCanOnlyBeChangedBeforeItStarts();
error InitialClaimTimeCanOnlyBeChangedBeforeItStarts();
error InitialClaimTimeMustBePositive();
error MigrationAlreadyDone();
error MigrationNotDone();

// Add this struct definition near the top of the contract, after other structs
struct MigrationParams {
    address beneficiary;
    uint256 totalAmount;
    uint256 cliffDuration;
    uint256 vestingDuration;
    uint256 initialReleasePercentage;
    uint256 vestingIntervalSeconds;
}

/**
 * @title VestingMechanism
 * @dev Implements a vesting mechanism for the RumToken project
 */
contract VestingMechanismV2 is AccessControl, ReentrancyGuard, MerkleTree, KYCVerification {
    using SafeERC20 for IERC20;

    bytes32 public constant VESTING_ADMIN_ROLE = keccak256("VESTING_ADMIN_ROLE");

    struct VestingSchedule {
        uint256 totalAmount;
        uint256 amountReleased;
        uint256 cliffDuration;
        uint256 vestingDuration;
        uint256 vestingIntervalSeconds;
        uint256 lastReleaseTime;
        uint256 initialReleasePercentage;        
    }


    mapping(address => VestingSchedule) private _vestingSchedules;
    mapping(address => bool) public hasTransferredVesting;

    IERC20 private _token;

    // TGE start timestamp
    uint256 public vestingStartTime;
    uint256 public initialClaimTime;

    event TokensReleased(address indexed beneficiary, uint256 amount, uint256 timestamp);
    event VestingRevoked(address indexed beneficiary);
    event VestingOwnershipTransferred(address indexed previousBeneficiary, address indexed newBeneficiary);
    event VestingScheduleCreated(address indexed beneficiary, uint256 totalAmount, uint256 cliffDuration, uint256 vestingDuration, uint256 initialReleasePercentage, uint256 vestingIntervalSeconds);

    // Add storage variable for old contract
    IVestingMechanism public oldVestingContract;
    mapping(address => bool) public migratedAddresses;

    event VestingMigrated(address indexed beneficiary, uint256 totalAmount, uint256 amountReleased);

    // Add migration state control
    bool public migrationDone;

    /**
     * @dev Sets the token that will be vested, initializes roles, and sets the TGE start timestamp.
     * @param tokenAddress The address of the RumToken contract.
     * @param vestingMerkleRoot The merkle root for vesting schedules.
     * @param _vestingStartTime The TGE start timestamp.
     */
    constructor(
        address adminAddress,
        address tokenAddress,
        bytes32 vestingMerkleRoot,
        uint256 _vestingStartTime,
        uint256 _initialClaimTime
    )
        MerkleTree(vestingMerkleRoot)
        KYCVerification(adminAddress)
    {
        if (tokenAddress == address(0)) revert TokenAddressZero();
        _token = IERC20(tokenAddress);
        vestingStartTime = _vestingStartTime;   
        initialClaimTime = _initialClaimTime;  
        _grantRole(DEFAULT_ADMIN_ROLE, adminAddress);   
        _grantRole(VESTING_ADMIN_ROLE, adminAddress);
    }

    /**
    * @dev Releases vested tokens to the beneficiary. If no vesting schedule exists, attempts to create one using Merkle tree verification.
    * @param params The parameters for releasing vested tokens, encapsulated in a struct.
    * @param proof Merkle proof to verify against the Merkle root for creating a new vesting schedule.
    */
    function release(ReleaseParams calldata params, bytes32[] calldata proof) external nonReentrant {
        require(msg.sender == params.beneficiary, "VestingMechanism: Caller must be the beneficiary");
        if (hasTransferredVesting[msg.sender]) revert CallerHasNoVestingSchedule();
        if (kycRequired) {
            if (!isKYCVerified(params.beneficiary)) revert BeneficiaryNotKYCVerified();
        }

        if (block.timestamp < initialClaimTime) revert ReleaseTimeNotReached();
        
        VestingSchedule storage schedule = _vestingSchedules[params.beneficiary];
        bool vestingCreated = false;
        // Check if the vesting schedule exists or needs to be created
        if (schedule.totalAmount == 0) {
            // Attempt to create a new vesting schedule if it does not exist
            bytes32 leaf = keccak256(abi.encodePacked(params.beneficiary, params.totalAmount, params.delayInSeconds, params.tgePercent, params.vestingPeriodDays, params.vestingPeriodDurationInSeconds));            
            if (!verifyProof(proof, leaf)) revert InvalidProof();
                                        
            schedule.totalAmount = params.totalAmount;
            schedule.amountReleased = 0;
            schedule.lastReleaseTime = 0;
            schedule.cliffDuration = params.delayInSeconds;
            schedule.vestingDuration = params.vestingPeriodDays * 86400; // Convert days to seconds
            schedule.initialReleasePercentage = params.tgePercent;      
            schedule.vestingIntervalSeconds = params.vestingPeriodDurationInSeconds;     
            vestingCreated = true;            
            emit VestingScheduleCreated(params.beneficiary, params.totalAmount, params.delayInSeconds, params.vestingPeriodDays * 86400, params.tgePercent, params.vestingPeriodDurationInSeconds);
        }        
        uint256 amountClaimable = _releasableAmount(params.beneficiary, schedule); 
        uint256 nextEligibleReleaseTime = _calculateNextEligibleReleaseTime(amountClaimable, schedule.lastReleaseTime, schedule.cliffDuration, schedule.vestingIntervalSeconds);
        if (vestingCreated && amountClaimable == 0 && block.timestamp < vestingStartTime + schedule.cliffDuration) {                        
            return;
        }
        if (block.timestamp < nextEligibleReleaseTime) revert ReleaseTimeNotReached();
        if (amountClaimable == 0) revert NoTokensDue();

        schedule.amountReleased += amountClaimable;
        schedule.lastReleaseTime = block.timestamp;        
        _token.safeTransfer(params.beneficiary, amountClaimable);

        emit TokensReleased(params.beneficiary, amountClaimable, block.timestamp);
    }

    struct VestingDetails {
        uint256 vestingStart;
        uint256 vestingEnd;
        uint256 amountClaimable;
        uint256 amountReleased;
        uint256 amountLeft;
        bool hasVestingSchedule;
        uint256 nextReleaseTime;
        bool isClaimable;
    }

    /**
     * @dev Calculates the next eligible release time for a given vesting schedule.
     * @param amountClaimable The amount that is claimable at the time of the function call.
     * @param lastReleaseTime The timestamp of the last release.
     * @param cliffDuration The duration of the cliff in seconds.
     * @param vestingIntervalSeconds The duration between vesting intervals in seconds.
     * @return uint256 The timestamp of the next eligible release time.
     */
    function _calculateNextEligibleReleaseTime(uint256 amountClaimable, uint256 lastReleaseTime, uint256 cliffDuration, uint256 vestingIntervalSeconds) private view returns (uint256) {
        uint256 vestingStart = vestingStartTime + cliffDuration;        
        uint256 nextEligibleReleaseTime;

        if ((lastReleaseTime > 0 && amountClaimable == 0 && block.timestamp < vestingStart) || (lastReleaseTime == 0 && amountClaimable == 0 && block.timestamp < vestingStart)) {
            nextEligibleReleaseTime = vestingStart;
        } else {
            if (block.timestamp >= vestingStart && lastReleaseTime < vestingStart) {
                nextEligibleReleaseTime = vestingStart;
            } else {
                nextEligibleReleaseTime = lastReleaseTime + vestingIntervalSeconds;
            }
        }

        return nextEligibleReleaseTime;
    }

    /**
    * @dev Retrieves vesting details for a beneficiary. If no vesting schedule exists, it calculates potential vesting details based on the provided parameters.
    * @param params The parameters for releasing or potentially creating a new vesting schedule for the beneficiary.
    * @return VestingDetails A struct containing detailed information about the beneficiary's vesting schedule.
    */
    function getVestingDetails(ReleaseParams calldata params)
        public
        view
        returns (VestingDetails memory)
    {
        VestingSchedule storage schedule = _vestingSchedules[params.beneficiary];
        bool hasVestingSchedule = schedule.totalAmount > 0;

        uint256 cliffDuration = hasVestingSchedule ? schedule.cliffDuration : params.delayInSeconds;
        uint256 vestingDuration = hasVestingSchedule ? schedule.vestingDuration : params.vestingPeriodDays * 86400; // Convert days to seconds
        uint256 vestingIntervalSeconds = hasVestingSchedule ? schedule.vestingIntervalSeconds : params.vestingPeriodDurationInSeconds;

        uint256 vestingStart = vestingStartTime + cliffDuration;                       
        uint256 vestingEnd = vestingStartTime + cliffDuration + vestingDuration;                        

        VestingSchedule memory tempSchedule = VestingSchedule({
            totalAmount: hasVestingSchedule ? schedule.totalAmount : params.totalAmount,
            amountReleased: schedule.amountReleased,
            cliffDuration: cliffDuration,
            vestingDuration: vestingDuration,
            vestingIntervalSeconds: vestingIntervalSeconds,
            lastReleaseTime: schedule.lastReleaseTime,
            initialReleasePercentage: hasVestingSchedule ? schedule.initialReleasePercentage : params.tgePercent                
        });
        uint256 amountClaimable = _releasableAmount(params.beneficiary, tempSchedule);
        uint256 amountLeft = schedule.totalAmount - schedule.amountReleased;
        uint256 nextEligibleReleaseTime;
        nextEligibleReleaseTime = _calculateNextEligibleReleaseTime(amountClaimable, schedule.lastReleaseTime, cliffDuration, vestingIntervalSeconds);
        bool isClaimable = amountClaimable > 0 && nextEligibleReleaseTime > 0 && block.timestamp >= nextEligibleReleaseTime;

        return VestingDetails({
            vestingStart: vestingStart,
            vestingEnd: vestingEnd,
            amountClaimable: amountClaimable,
            amountReleased: schedule.amountReleased,
            amountLeft: amountLeft,
            hasVestingSchedule: hasVestingSchedule,
            nextReleaseTime: nextEligibleReleaseTime,
            isClaimable: isClaimable
        });
    }
    /**
     * @dev Calculates the amount that has already vested but hasn't been released yet.
     * Private view function used internally to calculate releasable amount.
     * @param schedule The vesting schedule of the beneficiary.
     * @return The vested amount that hasn't been released yet.
     */
    function _releasableAmount(address user, VestingSchedule memory schedule) private view returns (uint256) {
        if (hasTransferredVesting[user]){
            return 0;
        }
        uint256 vestedAmount = _vestedAmount(schedule);                
        // Prevent underflow by checking if already released more than vested
        if (vestedAmount <= schedule.amountReleased) {
            return 0;
        }
        return vestedAmount - schedule.amountReleased;
    }

    /**
     * @dev Calculates the amount that has already vested.
     * Private view function used internally to calculate vested amount.
     * @param schedule The vesting schedule of the beneficiary.
     * @return The amount that has already vested.
     */
    function _vestedAmount(VestingSchedule memory schedule) private view returns (uint256) {
        uint256 currentTime = block.timestamp;

        // Calculate the initial release amount
        uint256 initialRelease = (schedule.totalAmount * schedule.initialReleasePercentage) / 100;

        if (currentTime >= vestingStartTime + schedule.cliffDuration + schedule.vestingDuration) {
            return schedule.totalAmount;
        } else if (currentTime >= vestingStartTime + schedule.cliffDuration) {
            // Calculate the vested amount after the cliff
            uint256 timeElapsedSinceCliff = currentTime - (vestingStartTime + schedule.cliffDuration);            
            uint256 vestingDurationAfterCliff = schedule.vestingDuration;
            uint256 vestedAmountAfterInitial = ((schedule.totalAmount - initialRelease) * timeElapsedSinceCliff) / vestingDurationAfterCliff;

            // Ensure the total vested amount does not exceed the total amount
            uint256 totalVested = initialRelease + vestedAmountAfterInitial;
            return totalVested > schedule.totalAmount ? schedule.totalAmount : totalVested;
        } else {
            // Before or at the cliff duration, the initial release is available
            return initialRelease;
        }
    }

    /**
     * @dev Allows changing the vesting start timestamp. Can only be called by an admin.
     * This operation is only allowed if the current time is before the existing vesting start time.
     * @param newVestingStartTime The new vesting start timestamp.
     */
    function setTgeStartTimestamp(uint256 newVestingStartTime) external onlyRole(VESTING_ADMIN_ROLE) {
        if (newVestingStartTime <= 0) revert TGEStartTimestampMustBePositive();
        if (block.timestamp > vestingStartTime) revert VestingStartTimeCanOnlyBeChangedBeforeItStarts();
        vestingStartTime = newVestingStartTime;        
    }

    /**
     * @dev Sets the initial claim time for the vesting mechanism.
     * Can only be called by an admin and only if the current time is before the initial claim time.
     * @param newInitialClaimTime The new initial claim time as a timestamp.
     */
    function setInitialClaimTime(uint256 newInitialClaimTime) external onlyRole(VESTING_ADMIN_ROLE) {
        if (newInitialClaimTime <= 0) revert InitialClaimTimeMustBePositive();
        if (block.timestamp >= vestingStartTime) revert InitialClaimTimeCanOnlyBeChangedBeforeItStarts();
        initialClaimTime = newInitialClaimTime;
    }

    /**
     * @dev Transfers the ownership of the caller's vesting schedule to a new beneficiary.
     * @param newBeneficiary The address of the new beneficiary.
     */
    function transferVestingOwnership(address newBeneficiary) external {
        if (newBeneficiary == address(0)) revert NewBeneficiaryIsZeroAddress();
        if (_vestingSchedules[msg.sender].totalAmount == 0) revert CallerHasNoVestingSchedule();
        if (_vestingSchedules[msg.sender].totalAmount == _vestingSchedules[msg.sender].amountReleased) revert AllTokensWereClaimed();
        require(newBeneficiary != address(this), "Vesting: new owner can not be the vesting contract");
        
        // Ensure the new beneficiary does not already have a vesting schedule
        if (_vestingSchedules[newBeneficiary].totalAmount > 0) revert NewBeneficiaryAlreadyHasVestingSchedule();

        // Transfer the vesting schedule
        hasTransferredVesting[msg.sender] = true;
        _vestingSchedules[newBeneficiary] = _vestingSchedules[msg.sender];

        // Reset the vesting schedule of the current beneficiary
        delete _vestingSchedules[msg.sender];

        emit VestingOwnershipTransferred(msg.sender, newBeneficiary);
    }

    /**
     * @dev Sets the migration as complete. Can only be called by admin.
     */
    function setMigrationDone() external onlyRole(VESTING_ADMIN_ROLE) {
        migrationDone = true;
    }

    /**
     * @dev Sets the address of the old vesting contract for migration
     * @param _oldVestingContract Address of the old vesting contract
     */
    function setOldVestingContract(address _oldVestingContract) external onlyRole(VESTING_ADMIN_ROLE) {
        if (migrationDone) revert MigrationAlreadyDone();
        require(_oldVestingContract != address(0), "Invalid old contract address");
        oldVestingContract = IVestingMechanism(_oldVestingContract);
    }

    /**
     * @dev Migrates vesting schedules from the old contract to the new one
     * @param migrationParams Array of MigrationParams structs containing vesting parameters
     */
    function migrateVestings(MigrationParams[] calldata migrationParams) external onlyRole(VESTING_ADMIN_ROLE) {
        if (migrationDone) revert MigrationAlreadyDone();
        require(address(oldVestingContract) != address(0), "Old contract not set");
        
        bool allMigrated = true;
        for (uint256 i = 0; i < migrationParams.length; i++) {
            MigrationParams memory params = migrationParams[i];
            if (!migratedAddresses[params.beneficiary]) {
                allMigrated = false;
                break;
            }
        }
        
        if (allMigrated) revert MigrationAlreadyDone();
        
        for (uint256 i = 0; i < migrationParams.length; i++) {
            MigrationParams memory params = migrationParams[i];
            if (migratedAddresses[params.beneficiary]) {    
                continue;
            }
            
            if (oldVestingContract.hasTransferredVesting(params.beneficiary)) {
                hasTransferredVesting[params.beneficiary] = true;
                continue;
            }

            // Get vesting details from old contract
            ReleaseParams memory releaseParams = ReleaseParams({
                beneficiary: params.beneficiary,
                totalAmount: params.totalAmount,
                delayInSeconds: params.cliffDuration,
                tgePercent: params.initialReleasePercentage,
                vestingPeriodDays: params.vestingDuration / 86400,  // Convert seconds to days
                vestingPeriodDurationInSeconds: params.vestingIntervalSeconds
            });

            (
                ,  // vestingStart
                ,  // vestingEnd
                ,  // amountClaimable
                uint256 amountReleased,
                ,  // amountLeft
                bool hasVestingSchedule,
                uint256 nextReleaseTime,
                
            ) = oldVestingContract.getVestingDetails(releaseParams);
            
            if (hasVestingSchedule) {
                uint256 lastReleaseTime = nextReleaseTime > 0 ? 
                        nextReleaseTime - params.vestingIntervalSeconds : 
                        block.timestamp;

                _vestingSchedules[params.beneficiary] = VestingSchedule({
                    totalAmount: params.totalAmount,
                    amountReleased: amountReleased,
                    cliffDuration: params.cliffDuration,
                    vestingDuration: params.vestingDuration,
                    vestingIntervalSeconds: params.vestingIntervalSeconds,
                    lastReleaseTime: lastReleaseTime,
                    initialReleasePercentage: params.initialReleasePercentage
                });

                migratedAddresses[params.beneficiary] = true;
                emit VestingMigrated(params.beneficiary, params.totalAmount, amountReleased);
            }
        }
    }

    /**
     * @dev Claims tokens from old contract. Can only be called before migration is done.
     */
    function claimFromOldVesting(
        uint256 totalAmount,
        bytes32[] calldata proof
    ) external onlyRole(VESTING_ADMIN_ROLE) {
        if (migrationDone) revert MigrationAlreadyDone();
        require(address(oldVestingContract) != address(0), "Old contract not set");
        
        // Get the token address from the old contract
        IERC20 oldToken = IERC20(_token);
        
        // Get the balance of tokens in the old contract
        uint256 balance = oldToken.balanceOf(address(oldVestingContract));
        require(balance > 0, "No tokens to claim");
        require(balance == totalAmount, "Insufficient balance to claim");

        // Create release parameters for claiming from old contract
        ReleaseParams memory params = ReleaseParams({
            beneficiary: address(this),
            totalAmount: totalAmount,
            delayInSeconds: 0,
            tgePercent: 100,
            vestingPeriodDays: 0,
            vestingPeriodDurationInSeconds: 1
        });

        // Call release on the old contract with the provided proof
        IVestingMechanism(address(oldVestingContract)).release(params, proof);
    }

    function getVestingSchedule(address beneficiary) external view returns (VestingSchedule memory) {
        return _vestingSchedules[beneficiary];
    }

}