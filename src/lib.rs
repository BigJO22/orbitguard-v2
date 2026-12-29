#![no_std]

#[cfg(test)]
extern crate std;
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, BytesN, Env, Symbol,
};

// A single indexed event envelope keeps the on-chain event schema stable while
// allowing indexers to distinguish lifecycle actions by `action`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrbitEvent {
    #[topic]
    pub action: Symbol,
    #[topic]
    pub actor: Address,
    pub object_id: u64,
    pub amount: i128,
}

const PERSISTENT_TTL_THRESHOLD: u32 = 10_000;
const PERSISTENT_TTL_EXTEND_TO: u32 = 6_000_000;
const INSTANCE_TTL_THRESHOLD: u32 = 10_000;
const INSTANCE_TTL_EXTEND_TO: u32 = 6_000_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    AlreadyRegistered = 3,
    NotRegistered = 4,
    InvalidAmount = 5,
    InsufficientAvailableBond = 6,
    InsufficientLockedBond = 7,
    ArithmeticError = 8,
    CommitmentNotFound = 9,
    RequestNotFound = 10,
    RequestNotActive = 11,
    CommitmentInactive = 12,
    UnauthorizedCommitment = 13,
    InvalidDeadline = 14,
    EvidenceAlreadySubmitted = 15,
    EvidenceNotSubmitted = 16,
    SubmissionDeadlinePassed = 17,
    ReviewPeriodActive = 18,
    UnauthorizedBuyer = 19,
    ReviewPeriodExpired = 20,
    UnauthorizedArbitrator = 21,
    DisputeNotActive = 22,
    DisputeResponseWindowActive = 23,
    ResponseAlreadySubmitted = 24,
    InvalidCompensation = 25,
    DeadlineTooFar = 26,
    BuyerRequestLimit = 27,
    CounterOverflow = 28,
    InvalidClosure = 29,
    DisputeResponseWindowExpired = 30,
    DisputeArbitrationGraceActive = 31,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SellerInfo {
    pub total_bond: i128,
    pub locked_bond: i128,
    pub registered_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ServiceCommitment {
    pub id: u64,
    pub seller: Address,
    pub terms_hash: BytesN<32>,
    pub bond_per_request: i128,
    pub created_at: u64,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RequestStatus {
    Active,
    Submitted,
    Disputed,
    Released,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProtectedRequest {
    pub id: u64,
    pub commitment_id: u64,
    pub buyer: Address,
    pub seller: Address,
    pub reserved_bond: i128,
    pub status: RequestStatus,
    pub created_at: u64,
    pub deadline: u64,
    pub evidence_hash: Option<BytesN<32>>,
    pub submitted_at: Option<u64>,
    pub review_deadline: Option<u64>,
    pub response_deadline: Option<u64>,
    pub seller_response_hash: Option<BytesN<32>>,
    pub resolved_compensation: Option<i128>,
    pub resolved_at: Option<u64>,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    BondToken,
    Seller(Address),
    NextCommitmentId,
    NextRequestId,
    Commitment(u64),
    Request(u64),
    BuyerActiveRequests(Address),
    Closure(u64),
}

#[contract]
pub struct OrbitGuard;

const REVIEW_PERIOD_SECONDS: u64 = 5 * 24 * 60 * 60;
const DISPUTE_RESPONSE_PERIOD_SECONDS: u64 = 2 * 24 * 60 * 60;
const DISPUTE_RESOLUTION_GRACE_SECONDS: u64 = 24 * 60 * 60;
const MAX_REQUEST_DURATION_SECONDS: u64 = 30 * 24 * 60 * 60;
const MAX_ACTIVE_REQUESTS_PER_BUYER: u32 = 5;
// Covers the maximum request + review + dispute windows with a wide safety margin.
const REQUEST_PERSISTENT_TTL_EXTEND_TO: u32 = 6_000_000;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RequestClosure {
    BuyerAccepted,
    UnchallengedFinalization,
    MutualRelease,
    Arbitrated,
    DeadlineExpired,
    DisputeTimeout,
}

#[contractimpl]
impl OrbitGuard {
    // INITIALIZATION

    pub fn initialize(env: Env, admin: Address, bond_token: Address) {
        if env.storage().instance().has(&DataKey::Admin) {
            panic_with_error!(&env, Error::AlreadyInitialized);
        }

        admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::BondToken, &bond_token);
        env.storage()
            .instance()
            .set(&DataKey::NextCommitmentId, &1u64);
        env.storage().instance().set(&DataKey::NextRequestId, &1u64);
        Self::extend_instance_ttl(&env);
    }

    // SELLER REGISTRATION

    pub fn register_seller(env: Env, seller: Address) {
        Self::require_initialized(&env);
        seller.require_auth();

        let key = DataKey::Seller(seller.clone());

        if env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::AlreadyRegistered);
        }

        let info = SellerInfo {
            total_bond: 0,
            locked_bond: 0,
            registered_at: env.ledger().timestamp(),
        };

        env.storage().persistent().set(&key, &info);
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_TTL_THRESHOLD,
            REQUEST_PERSISTENT_TTL_EXTEND_TO,
        );
        Self::emit(&env, "seller_register", seller, 0, 0);
    }

    // BOND DEPOSIT

    pub fn deposit_bond(env: Env, seller: Address, amount: i128) {
        Self::require_initialized(&env);
        seller.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }

        let mut info = Self::get_seller_info(&env, &seller);

        let new_total = info
            .total_bond
            .checked_add(amount)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));

        let token_address: Address = env.storage().instance().get(&DataKey::BondToken).unwrap();

        let token_client = token::Client::new(&env, &token_address);

        token_client.transfer(&seller, env.current_contract_address(), &amount);

        info.total_bond = new_total;

        let key = DataKey::Seller(seller.clone());
        env.storage().persistent().set(&key, &info);
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_TTL_THRESHOLD,
            REQUEST_PERSISTENT_TTL_EXTEND_TO,
        );
        Self::emit(&env, "bond_deposit", seller, 0, amount);
    }

    // BOND WITHDRAWAL

    pub fn withdraw_bond(env: Env, seller: Address, amount: i128) {
        Self::require_initialized(&env);
        seller.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }

        let mut info = Self::get_seller_info(&env, &seller);

        let available = info
            .total_bond
            .checked_sub(info.locked_bond)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));

        if amount > available {
            panic_with_error!(&env, Error::InsufficientAvailableBond);
        }

        let token_address: Address = env.storage().instance().get(&DataKey::BondToken).unwrap();

        let token_client = token::Client::new(&env, &token_address);

        token_client.transfer(&env.current_contract_address(), &seller, &amount);

        info.total_bond = info
            .total_bond
            .checked_sub(amount)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));

        let key = DataKey::Seller(seller.clone());
        env.storage().persistent().set(&key, &info);
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_TTL_THRESHOLD,
            REQUEST_PERSISTENT_TTL_EXTEND_TO,
        );
        Self::emit(&env, "bond_withdraw", seller, 0, amount);
    }

    // CREATE SERVICE COMMITMENT

    pub fn create_commitment(
        env: Env,
        seller: Address,
        terms_hash: BytesN<32>,
        bond_per_request: i128,
    ) -> u64 {
        Self::require_initialized(&env);
        seller.require_auth();

        if bond_per_request <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }

        Self::get_seller_info(&env, &seller);

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextCommitmentId)
            .unwrap_or_else(|| panic_with_error!(&env, Error::NotInitialized));

        let next_id = id
            .checked_add(1)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));

        let commitment = ServiceCommitment {
            id,
            seller,
            terms_hash,
            bond_per_request,
            created_at: env.ledger().timestamp(),
            active: true,
        };

        let commitment_key = DataKey::Commitment(id);
        env.storage().persistent().set(&commitment_key, &commitment);
        Self::extend_persistent_ttl(&env, &commitment_key);

        env.storage()
            .instance()
            .set(&DataKey::NextCommitmentId, &next_id);
        Self::emit(
            &env,
            "commit_create",
            commitment.seller.clone(),
            id,
            bond_per_request,
        );

        id
    }

    // DEACTIVATE COMMITMENT

    pub fn deactivate_commitment(env: Env, commitment_id: u64) {
        Self::require_initialized(&env);

        let mut commitment: ServiceCommitment = env
            .storage()
            .persistent()
            .get(&DataKey::Commitment(commitment_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::CommitmentNotFound));

        commitment.seller.require_auth();

        commitment.active = false;

        let key = DataKey::Commitment(commitment_id);
        env.storage().persistent().set(&key, &commitment);
        Self::extend_persistent_ttl(&env, &key);
        Self::emit(
            &env,
            "commit_deactivate",
            commitment.seller,
            commitment_id,
            0,
        );
    }

    // REACTIVATE COMMITMENT

    pub fn activate_commitment(env: Env, commitment_id: u64) {
        Self::require_initialized(&env);

        let mut commitment: ServiceCommitment = env
            .storage()
            .persistent()
            .get(&DataKey::Commitment(commitment_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::CommitmentNotFound));

        commitment.seller.require_auth();

        commitment.active = true;

        let key = DataKey::Commitment(commitment_id);
        env.storage().persistent().set(&key, &commitment);
        Self::extend_persistent_ttl(&env, &key);
        Self::emit(&env, "commit_activate", commitment.seller, commitment_id, 0);
    }

    // OPEN PROTECTED REQUEST

    pub fn open_request(env: Env, buyer: Address, commitment_id: u64, deadline: u64) -> u64 {
        Self::require_initialized(&env);
        buyer.require_auth();

        let now = env.ledger().timestamp();
        if deadline <= now {
            panic_with_error!(&env, Error::InvalidDeadline);
        }
        let duration = deadline
            .checked_sub(now)
            .unwrap_or_else(|| panic_with_error!(&env, Error::InvalidDeadline));
        if duration > MAX_REQUEST_DURATION_SECONDS {
            panic_with_error!(&env, Error::DeadlineTooFar);
        }
        let buyer_count_key = DataKey::BuyerActiveRequests(buyer.clone());
        let buyer_count: u32 = env
            .storage()
            .persistent()
            .get(&buyer_count_key)
            .unwrap_or(0);
        if buyer_count >= MAX_ACTIVE_REQUESTS_PER_BUYER {
            panic_with_error!(&env, Error::BuyerRequestLimit);
        }

        let commitment: ServiceCommitment = env
            .storage()
            .persistent()
            .get(&DataKey::Commitment(commitment_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::CommitmentNotFound));
        Self::extend_persistent_ttl(&env, &DataKey::Commitment(commitment_id));

        if !commitment.active {
            panic_with_error!(&env, Error::CommitmentInactive);
        }

        let mut seller_info = Self::get_seller_info(&env, &commitment.seller);

        let available = seller_info
            .total_bond
            .checked_sub(seller_info.locked_bond)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));

        if commitment.bond_per_request > available {
            panic_with_error!(&env, Error::InsufficientAvailableBond);
        }

        seller_info.locked_bond = seller_info
            .locked_bond
            .checked_add(commitment.bond_per_request)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));

        let request_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextRequestId)
            .unwrap_or_else(|| panic_with_error!(&env, Error::NotInitialized));

        let next_id = request_id
            .checked_add(1)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));

        let request = ProtectedRequest {
            id: request_id,
            commitment_id,
            buyer,
            seller: commitment.seller.clone(),
            reserved_bond: commitment.bond_per_request,
            status: RequestStatus::Active,
            created_at: env.ledger().timestamp(),
            deadline,
            evidence_hash: None,
            submitted_at: None,
            review_deadline: None,
            response_deadline: None,
            seller_response_hash: None,
            resolved_compensation: None,
            resolved_at: None,
        };

        let seller_key = DataKey::Seller(commitment.seller.clone());
        env.storage().persistent().set(&seller_key, &seller_info);

        let request_key = DataKey::Request(request_id);
        env.storage().persistent().set(&request_key, &request);
        let next_buyer_count = buyer_count
            .checked_add(1)
            .unwrap_or_else(|| panic_with_error!(&env, Error::CounterOverflow));
        env.storage()
            .persistent()
            .set(&buyer_count_key, &next_buyer_count);
        Self::extend_request_related_ttl(&env, &request);
        Self::emit(
            &env,
            "request_open",
            request.buyer.clone(),
            request_id,
            request.reserved_bond,
        );

        env.storage()
            .instance()
            .set(&DataKey::NextRequestId, &next_id);

        request_id
    }

    // DELIVERY EVIDENCE AND REVIEW

    pub fn submit_evidence(env: Env, seller: Address, request_id: u64, evidence_hash: BytesN<32>) {
        Self::require_initialized(&env);

        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));

        seller.require_auth();

        if seller != request.seller {
            panic_with_error!(&env, Error::UnauthorizedCommitment);
        }

        if request.status != RequestStatus::Active {
            panic_with_error!(&env, Error::EvidenceAlreadySubmitted);
        }

        let now = env.ledger().timestamp();

        if now > request.deadline {
            panic_with_error!(&env, Error::SubmissionDeadlinePassed);
        }

        let review_deadline = now
            .checked_add(REVIEW_PERIOD_SECONDS)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));

        request.evidence_hash = Some(evidence_hash);
        request.submitted_at = Some(now);
        request.review_deadline = Some(review_deadline);
        request.status = RequestStatus::Submitted;

        let key = DataKey::Request(request_id);
        env.storage().persistent().set(&key, &request);
        Self::extend_request_related_ttl(&env, &request);
        Self::emit(
            &env,
            "evidence_submit",
            seller,
            request_id,
            request.reserved_bond,
        );
    }

    pub fn accept_delivery(env: Env, buyer: Address, request_id: u64) {
        Self::require_initialized(&env);

        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));

        buyer.require_auth();

        if buyer != request.buyer {
            panic_with_error!(&env, Error::UnauthorizedBuyer);
        }

        if request.status != RequestStatus::Submitted {
            panic_with_error!(&env, Error::EvidenceNotSubmitted);
        }

        let review_deadline = request
            .review_deadline
            .unwrap_or_else(|| panic_with_error!(&env, Error::EvidenceNotSubmitted));

        if env.ledger().timestamp() > review_deadline {
            panic_with_error!(&env, Error::ReviewPeriodExpired);
        }

        Self::close_request(
            &env,
            &mut request,
            RequestClosure::BuyerAccepted,
            buyer,
            0,
            "delivery_accept",
        );
    }

    pub fn challenge_delivery(env: Env, buyer: Address, request_id: u64) {
        Self::require_initialized(&env);

        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));

        buyer.require_auth();

        if buyer != request.buyer {
            panic_with_error!(&env, Error::UnauthorizedBuyer);
        }

        if request.status != RequestStatus::Submitted {
            panic_with_error!(&env, Error::EvidenceNotSubmitted);
        }

        let review_deadline = request
            .review_deadline
            .unwrap_or_else(|| panic_with_error!(&env, Error::EvidenceNotSubmitted));

        if env.ledger().timestamp() > review_deadline {
            panic_with_error!(&env, Error::ReviewPeriodExpired);
        }

        let response_deadline = env
            .ledger()
            .timestamp()
            .checked_add(DISPUTE_RESPONSE_PERIOD_SECONDS)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));

        request.response_deadline = Some(response_deadline);
        request.status = RequestStatus::Disputed;

        let key = DataKey::Request(request_id);
        env.storage().persistent().set(&key, &request);
        Self::extend_request_related_ttl(&env, &request);
        Self::emit(
            &env,
            "dispute_open",
            buyer,
            request_id,
            request.reserved_bond,
        );
    }

    // BUYER MAY ESCALATE A MISSED DELIVERY DEADLINE; NO AUTOMATIC SLASH OCCURS.
    pub fn open_deadline_dispute(env: Env, buyer: Address, request_id: u64) {
        Self::require_initialized(&env);
        buyer.require_auth();
        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));
        if buyer != request.buyer {
            panic_with_error!(&env, Error::UnauthorizedBuyer);
        }
        if request.status != RequestStatus::Active {
            panic_with_error!(&env, Error::RequestNotActive);
        }
        let now = env.ledger().timestamp();
        if now <= request.deadline {
            panic_with_error!(&env, Error::InvalidDeadline);
        }
        let expiry = request
            .deadline
            .checked_add(DISPUTE_RESPONSE_PERIOD_SECONDS)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));
        if now > expiry {
            panic_with_error!(&env, Error::SubmissionDeadlinePassed);
        }
        let response_deadline = now
            .checked_add(DISPUTE_RESPONSE_PERIOD_SECONDS)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));
        request.response_deadline = Some(response_deadline);
        request.status = RequestStatus::Disputed;
        let key = DataKey::Request(request_id);
        env.storage().persistent().set(&key, &request);
        Self::extend_request_related_ttl(&env, &request);
        Self::emit(
            &env,
            "deadline_dispute_open",
            buyer,
            request_id,
            request.reserved_bond,
        );
    }

    // SELLER DISPUTE RESPONSE

    pub fn submit_dispute_response(
        env: Env,
        seller: Address,
        request_id: u64,
        response_hash: BytesN<32>,
    ) {
        Self::require_initialized(&env);

        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));

        seller.require_auth();

        if seller != request.seller {
            panic_with_error!(&env, Error::UnauthorizedCommitment);
        }
        if request.status != RequestStatus::Disputed {
            panic_with_error!(&env, Error::DisputeNotActive);
        }
        if request.seller_response_hash.is_some() {
            panic_with_error!(&env, Error::ResponseAlreadySubmitted);
        }

        let response_deadline = request
            .response_deadline
            .unwrap_or_else(|| panic_with_error!(&env, Error::DisputeNotActive));
        if env.ledger().timestamp() > response_deadline {
            panic_with_error!(&env, Error::DisputeResponseWindowExpired);
        }

        request.seller_response_hash = Some(response_hash);
        let key = DataKey::Request(request_id);
        env.storage().persistent().set(&key, &request);
        Self::extend_request_related_ttl(&env, &request);
        Self::emit(&env, "dispute_response", seller, request_id, 0);
    }

    // ARBITRATOR RESOLUTION
    // The contract administrator is the trusted arbitrator in this prototype.
    // The arbitrator may award 0..=reserved_bond to the buyer.

    pub fn resolve_dispute(
        env: Env,
        arbitrator: Address,
        request_id: u64,
        buyer_compensation: i128,
    ) {
        Self::require_initialized(&env);

        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .unwrap_or_else(|| panic_with_error!(&env, Error::NotInitialized));
        arbitrator.require_auth();
        if arbitrator != admin {
            panic_with_error!(&env, Error::UnauthorizedArbitrator);
        }

        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));

        if request.status != RequestStatus::Disputed {
            panic_with_error!(&env, Error::DisputeNotActive);
        }
        let response_deadline = request
            .response_deadline
            .unwrap_or_else(|| panic_with_error!(&env, Error::DisputeNotActive));
        if env.ledger().timestamp() <= response_deadline {
            panic_with_error!(&env, Error::DisputeResponseWindowActive);
        }
        if buyer_compensation < 0 || buyer_compensation > request.reserved_bond {
            panic_with_error!(&env, Error::InvalidCompensation);
        }

        // The arbitrator alone determines compensation after the response window.
        // Opening a dispute never transfers or slashes collateral.
        if buyer_compensation > 0 {
            let token_address: Address = env
                .storage()
                .instance()
                .get(&DataKey::BondToken)
                .unwrap_or_else(|| panic_with_error!(&env, Error::NotInitialized));
            let token_client = token::Client::new(&env, &token_address);
            token_client.transfer(
                &env.current_contract_address(),
                &request.buyer,
                &buyer_compensation,
            );
        }
        request.resolved_compensation = Some(buyer_compensation);
        request.resolved_at = Some(env.ledger().timestamp());
        Self::close_request(
            &env,
            &mut request,
            RequestClosure::Arbitrated,
            arbitrator,
            buyer_compensation,
            "dispute_resolve",
        );
    }

    pub fn finalize_unchallenged(env: Env, request_id: u64) {
        Self::require_initialized(&env);

        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));

        if request.status != RequestStatus::Submitted {
            panic_with_error!(&env, Error::EvidenceNotSubmitted);
        }

        let review_deadline = request
            .review_deadline
            .unwrap_or_else(|| panic_with_error!(&env, Error::EvidenceNotSubmitted));

        if env.ledger().timestamp() <= review_deadline {
            panic_with_error!(&env, Error::ReviewPeriodActive);
        }

        let actor = request.seller.clone();
        Self::close_request(
            &env,
            &mut request,
            RequestClosure::UnchallengedFinalization,
            actor,
            0,
            "request_finalize",
        );
    }

    // RELEASE PROTECTED REQUEST

    pub fn release_request(env: Env, request_id: u64) {
        Self::require_initialized(&env);

        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));

        if request.status != RequestStatus::Active {
            panic_with_error!(&env, Error::RequestNotActive);
        }

        request.buyer.require_auth();
        request.seller.require_auth();

        let actor = request.buyer.clone();
        Self::close_request(
            &env,
            &mut request,
            RequestClosure::MutualRelease,
            actor,
            0,
            "request_release",
        );
    }

    // Anyone may release stale Active collateral after the deadline and dispute grace period.
    // This path never compensates either party; it only prevents indefinite bond locking.
    pub fn expire_active_request(env: Env, request_id: u64) {
        Self::require_initialized(&env);
        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));
        if request.status != RequestStatus::Active {
            panic_with_error!(&env, Error::RequestNotActive);
        }
        let expiry = request
            .deadline
            .checked_add(DISPUTE_RESPONSE_PERIOD_SECONDS)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));
        if env.ledger().timestamp() <= expiry {
            panic_with_error!(&env, Error::InvalidDeadline);
        }
        let actor = request.seller.clone();
        Self::close_request(
            &env,
            &mut request,
            RequestClosure::DeadlineExpired,
            actor,
            0,
            "request_expire",
        );
    }

    // Permissionless exit for disputed requests after the arbitration grace period.
    // Releases locked collateral with zero compensation; admin arbitration remains
    // available until a timeout or admin resolution closes the request.
    pub fn expire_disputed_request(env: Env, request_id: u64) {
        Self::require_initialized(&env);
        let mut request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));
        if request.status != RequestStatus::Disputed {
            panic_with_error!(&env, Error::DisputeNotActive);
        }
        let response_deadline = request
            .response_deadline
            .unwrap_or_else(|| panic_with_error!(&env, Error::DisputeNotActive));
        let timeout_at = response_deadline
            .checked_add(DISPUTE_RESOLUTION_GRACE_SECONDS)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ArithmeticError));
        if env.ledger().timestamp() <= timeout_at {
            panic_with_error!(&env, Error::DisputeArbitrationGraceActive);
        }
        let actor = request.seller.clone();
        Self::close_request(
            &env,
            &mut request,
            RequestClosure::DisputeTimeout,
            actor,
            0,
            "dispute_timeout",
        );
    }

    pub fn get_buyer_active_requests(env: Env, buyer: Address) -> u32 {
        let key = DataKey::BuyerActiveRequests(buyer);
        env.storage().persistent().get(&key).unwrap_or(0)
    }

    pub fn get_request_closure(env: Env, request_id: u64) -> RequestClosure {
        let key = DataKey::Closure(request_id);
        let value: RequestClosure = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, Error::InvalidClosure));
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_TTL_THRESHOLD,
            REQUEST_PERSISTENT_TTL_EXTEND_TO,
        );
        if let Some(request) = env
            .storage()
            .persistent()
            .get::<_, ProtectedRequest>(&DataKey::Request(request_id))
        {
            Self::extend_request_related_ttl(&env, &request);
        }
        value
    }

    // READ FUNCTIONS

    pub fn get_seller(env: Env, seller: Address) -> SellerInfo {
        Self::get_seller_info(&env, &seller)
    }

    pub fn get_commitment(env: Env, commitment_id: u64) -> ServiceCommitment {
        let key = DataKey::Commitment(commitment_id);
        let value = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, Error::CommitmentNotFound));
        Self::extend_persistent_ttl(&env, &key);
        value
    }

    pub fn get_request(env: Env, request_id: u64) -> ProtectedRequest {
        let key = DataKey::Request(request_id);
        let value = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));
        Self::extend_request_related_ttl(&env, &value);
        value
    }

    // Permissionless TTL-only maintenance. These functions never modify balances,
    // commitments, request status, closures, or any other financial state. They
    // cannot extend archived entries; those require an external footprint restore.
    pub fn refresh_seller_ttl(env: Env, seller: Address) {
        Self::require_initialized(&env);
        let key = DataKey::Seller(seller);
        if !env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::NotRegistered);
        }
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_TTL_THRESHOLD,
            PERSISTENT_TTL_EXTEND_TO,
        );
    }

    pub fn refresh_commitment_ttl(env: Env, commitment_id: u64) {
        Self::require_initialized(&env);
        let key = DataKey::Commitment(commitment_id);
        if !env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::CommitmentNotFound);
        }
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_TTL_THRESHOLD,
            PERSISTENT_TTL_EXTEND_TO,
        );
    }

    pub fn refresh_request_ttl(env: Env, request_id: u64) {
        Self::require_initialized(&env);
        let key = DataKey::Request(request_id);
        let request: ProtectedRequest = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, Error::RequestNotFound));
        Self::extend_request_related_ttl(&env, &request);
        let closure_key = DataKey::Closure(request_id);
        if env.storage().persistent().has(&closure_key) {
            env.storage().persistent().extend_ttl(
                &closure_key,
                PERSISTENT_TTL_THRESHOLD,
                PERSISTENT_TTL_EXTEND_TO,
            );
        }
    }

    pub fn refresh_closure_ttl(env: Env, request_id: u64) {
        Self::require_initialized(&env);
        let key = DataKey::Closure(request_id);
        if !env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::InvalidClosure);
        }
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_TTL_THRESHOLD,
            PERSISTENT_TTL_EXTEND_TO,
        );
        if let Some(request) = env
            .storage()
            .persistent()
            .get::<_, ProtectedRequest>(&DataKey::Request(request_id))
        {
            Self::extend_request_related_ttl(&env, &request);
        }
    }

    // INTERNAL HELPERS

    fn require_initialized(env: &Env) {
        if !env.storage().instance().has(&DataKey::Admin) {
            panic_with_error!(env, Error::NotInitialized);
        }
        Self::extend_instance_ttl(env);
    }

    fn extend_instance_ttl(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    }

    fn extend_persistent_ttl(env: &Env, key: &DataKey) {
        if env.storage().persistent().has(key) {
            env.storage().persistent().extend_ttl(
                key,
                PERSISTENT_TTL_THRESHOLD,
                PERSISTENT_TTL_EXTEND_TO,
            );
        }
    }

    fn emit(env: &Env, action: &str, actor: Address, object_id: u64, amount: i128) {
        OrbitEvent {
            action: Symbol::new(env, action),
            actor,
            object_id,
            amount,
        }
        .publish(env);
    }

    fn close_request(
        env: &Env,
        request: &mut ProtectedRequest,
        closure: RequestClosure,
        actor: Address,
        compensation: i128,
        event_action: &str,
    ) {
        let source_status_matches = match closure {
            RequestClosure::BuyerAccepted | RequestClosure::UnchallengedFinalization => {
                request.status == RequestStatus::Submitted
            }
            RequestClosure::MutualRelease | RequestClosure::DeadlineExpired => {
                request.status == RequestStatus::Active
            }
            RequestClosure::Arbitrated | RequestClosure::DisputeTimeout => {
                request.status == RequestStatus::Disputed
            }
        };
        if !source_status_matches {
            panic_with_error!(env, Error::InvalidClosure);
        }
        if compensation < 0
            || compensation > request.reserved_bond
            || (compensation > 0 && closure != RequestClosure::Arbitrated)
        {
            panic_with_error!(env, Error::InvalidCompensation);
        }
        let mut seller_info = Self::get_seller_info(env, &request.seller);
        if request.reserved_bond > seller_info.locked_bond {
            panic_with_error!(env, Error::InsufficientLockedBond);
        }
        seller_info.locked_bond = seller_info
            .locked_bond
            .checked_sub(request.reserved_bond)
            .unwrap_or_else(|| panic_with_error!(env, Error::ArithmeticError));
        if compensation > 0 {
            seller_info.total_bond = seller_info
                .total_bond
                .checked_sub(compensation)
                .unwrap_or_else(|| panic_with_error!(env, Error::ArithmeticError));
        }
        let seller_key = DataKey::Seller(request.seller.clone());
        env.storage().persistent().set(&seller_key, &seller_info);

        // Tolerant decrement supports records created before this counter existed.
        // Missing counters are not reconstructed from a single request's reservation.
        let buyer_key = DataKey::BuyerActiveRequests(request.buyer.clone());
        let existing_count: Option<u32> = env.storage().persistent().get(&buyer_key);
        if let Some(count) = existing_count {
            if count > 0 {
                env.storage().persistent().set(&buyer_key, &(count - 1));
            }
        }
        request.status = RequestStatus::Released;
        let closure_key = DataKey::Closure(request.id);
        env.storage().persistent().set(&closure_key, &closure);
        env.storage().persistent().extend_ttl(
            &closure_key,
            PERSISTENT_TTL_THRESHOLD,
            REQUEST_PERSISTENT_TTL_EXTEND_TO,
        );
        let request_key = DataKey::Request(request.id);
        env.storage().persistent().set(&request_key, request);
        Self::extend_request_related_ttl(env, request);
        Self::emit(env, event_action, actor, request.id, compensation);
    }

    // All request-related persistent records (request, seller, buyer active-request
    // counter, and closure) share the same long retention horizon.
    fn extend_request_related_ttl(env: &Env, request: &ProtectedRequest) {
        let request_key = DataKey::Request(request.id);
        let seller_key = DataKey::Seller(request.seller.clone());
        let buyer_key = DataKey::BuyerActiveRequests(request.buyer.clone());

        env.storage().persistent().extend_ttl(
            &request_key,
            PERSISTENT_TTL_THRESHOLD,
            REQUEST_PERSISTENT_TTL_EXTEND_TO,
        );

        if env.storage().persistent().has(&seller_key) {
            env.storage().persistent().extend_ttl(
                &seller_key,
                PERSISTENT_TTL_THRESHOLD,
                REQUEST_PERSISTENT_TTL_EXTEND_TO,
            );
        }

        if env.storage().persistent().has(&buyer_key) {
            env.storage().persistent().extend_ttl(
                &buyer_key,
                PERSISTENT_TTL_THRESHOLD,
                REQUEST_PERSISTENT_TTL_EXTEND_TO,
            );
        }
    }

    fn get_seller_info(env: &Env, seller: &Address) -> SellerInfo {
        let key = DataKey::Seller(seller.clone());
        let info = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, Error::NotRegistered));
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_TTL_THRESHOLD,
            REQUEST_PERSISTENT_TTL_EXTEND_TO,
        );
        info
    }
}

mod test;
