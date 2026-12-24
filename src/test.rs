#![cfg(test)]

use super::*;

use soroban_sdk::{
    testutils::{
        Address as _,
        MockAuth,
        MockAuthInvoke,
        Ledger,
        Events as _,
        storage::{Instance as InstanceStorage, Persistent as PersistentStorage},
    },
    token,
    Address,
    BytesN,
    Env,
    IntoVal,
};

fn setup() -> (Env, Address, Address, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let seller = Address::generate(&env);

    let token_address = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let contract_id = env.register(OrbitGuard, ());

    let client = OrbitGuardClient::new(&env, &contract_id);

    client.initialize(&admin, &token_address);

    let token_admin = token::StellarAssetClient::new(&env, &token_address);
    token_admin.mint(&seller, &1_000);

    (env, contract_id, admin, seller, token_address)
}

fn test_hash(env: &Env, value: u8) -> BytesN<32> {
    BytesN::from_array(env, &[value; 32])
}

fn setup_active_request() -> (Env, Address, Address, Address, u64) {
    let (env, contract_id, _, seller, _) = setup();

    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let commitment_id =
        client.create_commitment(&seller, &test_hash(&env, 10), &200);

    let request_id = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    (env, contract_id, buyer, seller, request_id)
}

fn setup_disputed_request() -> (Env, Address, Address, Address, Address, Address, u64) {
    let (env, contract_id, admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 90), &200);
    let request_id = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 91));
    client.challenge_delivery(&buyer, &request_id);

    (env, contract_id, admin, buyer, seller, token_address, request_id)
}

#[test]
fn test_seller_registration() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.register_seller(&seller);

    let info = client.get_seller(&seller);

    assert_eq!(info.total_bond, 0);
    assert_eq!(info.locked_bond, 0);
}

#[test]
fn test_deposit_and_withdraw_bond() {
    let (env, contract_id, _, seller, token_address) = setup();

    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &600);

    assert_eq!(token_client.balance(&seller), 400);
    assert_eq!(client.get_seller(&seller).total_bond, 600);

    client.withdraw_bond(&seller, &200);

    let info = client.get_seller(&seller);

    assert_eq!(info.total_bond, 400);
    assert_eq!(token_client.balance(&seller), 600);
}

#[test]
fn test_seller_can_create_commitment() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.register_seller(&seller);

    let commitment_id =
        client.create_commitment(&seller, &test_hash(&env, 1), &100);

    let commitment = client.get_commitment(&commitment_id);

    assert_eq!(commitment.id, commitment_id);
    assert_eq!(commitment.seller, seller);
    assert_eq!(commitment.bond_per_request, 100);
    assert!(commitment.active);
}

#[test]
fn test_open_request_reserves_bond() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let commitment_id =
        client.create_commitment(&seller, &test_hash(&env, 2), &200);

    let request_id = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    let request = client.get_request(&request_id);
    let info = client.get_seller(&seller);

    assert_eq!(request.status, RequestStatus::Active);
    assert_eq!(request.reserved_bond, 200);
    assert_eq!(info.total_bond, 500);
    assert_eq!(info.locked_bond, 200);
}

#[test]
fn test_multiple_requests_share_available_bond_safely() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    let buyer_one = Address::generate(&env);
    let buyer_two = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let commitment_id =
        client.create_commitment(&seller, &test_hash(&env, 3), &200);

    let first = client.open_request(&buyer_one, &commitment_id, &(env.ledger().timestamp() + 86_400));
    let second = client.open_request(&buyer_two, &commitment_id, &(env.ledger().timestamp() + 86_400));

    assert_ne!(first, second);
    assert_eq!(client.get_seller(&seller).locked_bond, 400);
}

#[test]
fn test_request_rejected_when_bond_is_insufficient() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    let buyer_one = Address::generate(&env);
    let buyer_two = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &300);

    let commitment_id =
        client.create_commitment(&seller, &test_hash(&env, 4), &200);

    client.open_request(&buyer_one, &commitment_id, &(env.ledger().timestamp() + 86_400));

    assert!(
        client.try_open_request(&buyer_two, &commitment_id, &(env.ledger().timestamp() + 86_400)).is_err()
    );

    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_buyer_and_seller_release_request() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let commitment_id =
        client.create_commitment(&seller, &test_hash(&env, 5), &200);

    let request_id = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    client.release_request(&request_id);

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );

    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_released_request_cannot_release_twice() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let commitment_id =
        client.create_commitment(&seller, &test_hash(&env, 6), &200);

    let request_id = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    client.release_request(&request_id);

    assert!(client.try_release_request(&request_id).is_err());
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_unregistered_seller_cannot_create_commitment() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    assert!(
        client.try_create_commitment(&seller, &test_hash(&env, 7), &100).is_err()
    );
}

#[test]
fn test_buyer_alone_cannot_release_request() {
    let (env, contract_id, buyer, seller, request_id) =
        setup_active_request();

    let client = OrbitGuardClient::new(&env, &contract_id);

    let invocation = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "release_request",
        args: (request_id,).into_val(&env),
        sub_invokes: &[],
    };

    let auths = [MockAuth {
        address: &buyer,
        invoke: &invocation,
    }];

    env.mock_auths(&auths);

    assert!(client.try_release_request(&request_id).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Active);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_seller_alone_cannot_release_request() {
    let (env, contract_id, _buyer, seller, request_id) =
        setup_active_request();

    let client = OrbitGuardClient::new(&env, &contract_id);

    let invocation = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "release_request",
        args: (request_id,).into_val(&env),
        sub_invokes: &[],
    };

    let auths = [MockAuth {
        address: &seller,
        invoke: &invocation,
    }];

    env.mock_auths(&auths);

    assert!(client.try_release_request(&request_id).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Active);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_buyer_and_seller_can_authorize_release() {
    let (env, contract_id, buyer, seller, request_id) =
        setup_active_request();

    let client = OrbitGuardClient::new(&env, &contract_id);

    let invocation = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "release_request",
        args: (request_id,).into_val(&env),
        sub_invokes: &[],
    };

    let auths = [
        MockAuth {
            address: &buyer,
            invoke: &invocation,
        },
        MockAuth {
            address: &seller,
            invoke: &invocation,
        },
    ];

    env.mock_auths(&auths);

    client.release_request(&request_id);

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_unrelated_account_cannot_release_request() {
    let (env, contract_id, _buyer, seller, request_id) =
        setup_active_request();

    let client = OrbitGuardClient::new(&env, &contract_id);
    let stranger = Address::generate(&env);

    let invocation = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "release_request",
        args: (request_id,).into_val(&env),
        sub_invokes: &[],
    };

    let auths = [MockAuth {
        address: &stranger,
        invoke: &invocation,
    }];

    env.mock_auths(&auths);

    assert!(client.try_release_request(&request_id).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Active);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}


// DELIVERY EVIDENCE AND REVIEW TESTS

#[test]
fn test_seller_can_submit_evidence() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let evidence = test_hash(&env, 21);

    client.submit_evidence(&seller, &request_id, &evidence);

    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Submitted);
    assert_eq!(request.evidence_hash, Some(evidence));
    assert_eq!(request.submitted_at, Some(env.ledger().timestamp()));
    assert!(request.review_deadline.is_some());
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_buyer_can_accept_submitted_delivery() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 22));
    client.accept_delivery(&buyer, &request_id);

    assert_eq!(client.get_request(&request_id).status, RequestStatus::Released);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_buyer_can_challenge_submitted_delivery() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 23));
    client.challenge_delivery(&buyer, &request_id);

    assert_eq!(client.get_request(&request_id).status, RequestStatus::Disputed);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_evidence_cannot_be_submitted_twice() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 24));

    assert!(client.try_submit_evidence(
        &seller,
        &request_id,
        &test_hash(&env, 25)
    ).is_err());

    assert_eq!(client.get_request(&request_id).status, RequestStatus::Submitted);
}

#[test]
fn test_unchallenged_request_cannot_finalize_during_review_period() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 26));

    assert!(client.try_finalize_unchallenged(&request_id).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Submitted);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

// ADDITIONAL DELIVERY SECURITY AND LIFECYCLE TESTS

fn set_ledger_timestamp(env: &Env, timestamp: u64) {
    env.ledger().with_mut(|ledger| {
        ledger.timestamp = timestamp;
    });
}

#[test]
fn test_other_seller_cannot_submit_evidence() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let other_seller = Address::generate(&env);

    assert!(client.try_submit_evidence(
        &other_seller,
        &request_id,
        &test_hash(&env, 31),
    ).is_err());

    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Active);
    assert_eq!(request.evidence_hash, None);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_evidence_submission_after_deadline_is_rejected() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let deadline = client.get_request(&request_id).deadline;

    set_ledger_timestamp(&env, deadline + 1);

    assert!(client.try_submit_evidence(
        &seller,
        &request_id,
        &test_hash(&env, 32),
    ).is_err());

    assert_eq!(client.get_request(&request_id).status, RequestStatus::Active);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_stranger_cannot_accept_delivery() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let stranger = Address::generate(&env);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 33));

    assert!(client.try_accept_delivery(&stranger, &request_id).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Submitted);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_stranger_cannot_challenge_delivery() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let stranger = Address::generate(&env);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 34));

    assert!(client.try_challenge_delivery(&stranger, &request_id).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Submitted);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_disputed_request_cannot_be_finalized_as_unchallenged() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 35));
    client.challenge_delivery(&buyer, &request_id);

    let review_deadline = client.get_request(&request_id).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline + 1);

    assert!(client.try_finalize_unchallenged(&request_id).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Disputed);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_unchallenged_request_finalizes_after_review_period() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 36));

    let review_deadline = client.get_request(&request_id).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline + 1);

    client.finalize_unchallenged(&request_id);

    assert_eq!(client.get_request(&request_id).status, RequestStatus::Released);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_disputed_request_keeps_collateral_locked() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 37));
    client.challenge_delivery(&buyer, &request_id);

    assert_eq!(client.get_request(&request_id).status, RequestStatus::Disputed);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
    assert_eq!(
        client.get_seller(&seller).total_bond - client.get_seller(&seller).locked_bond,
        300,
    );
}

// DISPUTE RESOLUTION TESTS

#[test]
fn test_seller_can_submit_dispute_response_once() {
    let (env, contract_id, _admin, _buyer, seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response = test_hash(&env, 92);

    client.submit_dispute_response(&seller, &request_id, &response);
    assert_eq!(client.get_request(&request_id).seller_response_hash, Some(response));
    assert!(client.try_submit_dispute_response(&seller, &request_id, &test_hash(&env, 93)).is_err());
}

#[test]
fn test_other_seller_cannot_submit_dispute_response() {
    let (env, contract_id, _admin, _buyer, _seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let other_seller = Address::generate(&env);

    assert!(client.try_submit_dispute_response(&other_seller, &request_id, &test_hash(&env, 94)).is_err());
    assert_eq!(client.get_request(&request_id).seller_response_hash, None);
}

#[test]
fn test_arbitrator_cannot_resolve_before_response_window_closes() {
    let (env, contract_id, admin, _buyer, _seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    assert!(client.try_resolve_dispute(&admin, &request_id, &100).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Disputed);
}

#[test]
fn test_non_admin_cannot_resolve_dispute() {
    let (env, contract_id, _admin, _buyer, _seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let stranger = Address::generate(&env);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    assert!(client.try_resolve_dispute(&stranger, &request_id, &100).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Disputed);
}

#[test]
fn test_arbitrator_can_award_capped_buyer_compensation() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    client.resolve_dispute(&admin, &request_id, &75);

    let request = client.get_request(&request_id);
    let seller_info = client.get_seller(&seller);
    assert_eq!(request.status, RequestStatus::Released);
    assert_eq!(request.resolved_compensation, Some(75));
    assert!(request.resolved_at.is_some());
    assert_eq!(token_client.balance(&buyer), 75);
    assert_eq!(token_client.balance(&contract_id), 425);
    assert_eq!(seller_info.total_bond, 425);
    assert_eq!(seller_info.locked_bond, 0);
}

#[test]
fn test_arbitrator_cannot_award_more_than_reserved_bond() {
    let (env, contract_id, admin, _buyer, seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    assert!(client.try_resolve_dispute(&admin, &request_id, &201).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Disputed);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_arbitrator_can_resolve_in_sellers_favour_with_zero_compensation() {
    let (env, contract_id, admin, _buyer, seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    client.resolve_dispute(&admin, &request_id, &0);

    assert_eq!(client.get_request(&request_id).resolved_compensation, Some(0));
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Released);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_resolved_dispute_cannot_be_resolved_twice() {
    let (env, contract_id, admin, _buyer, _seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    client.resolve_dispute(&admin, &request_id, &50);
    assert!(client.try_resolve_dispute(&admin, &request_id, &50).is_err());
}

// COMMITMENT MANAGEMENT TESTS

#[test]
fn test_seller_can_deactivate_commitment() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.register_seller(&seller);

    let id = client.create_commitment(
        &seller,
        &test_hash(&env, 11),
        &100,
    );

    client.deactivate_commitment(&id);

    assert!(!client.get_commitment(&id).active);
}

#[test]
fn test_inactive_commitment_rejects_new_requests() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let id = client.create_commitment(
        &seller,
        &test_hash(&env, 12),
        &100,
    );

    client.deactivate_commitment(&id);

    assert!(client.try_open_request(&buyer, &id, &(env.ledger().timestamp() + 86_400)).is_err());
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_existing_request_survives_commitment_deactivation() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let id = client.create_commitment(
        &seller,
        &test_hash(&env, 13),
        &200,
    );

    let request_id = client.open_request(&buyer, &id, &(env.ledger().timestamp() + 86_400));

    client.deactivate_commitment(&id);

    assert!(!client.get_commitment(&id).active);
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_seller_can_reactivate_commitment() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.register_seller(&seller);

    let id = client.create_commitment(
        &seller,
        &test_hash(&env, 14),
        &100,
    );

    client.deactivate_commitment(&id);
    client.activate_commitment(&id);

    assert!(client.get_commitment(&id).active);
}

#[test]
fn test_other_seller_cannot_deactivate_commitment() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    let other_seller = Address::generate(&env);

    client.register_seller(&seller);
    client.register_seller(&other_seller);

    let id = client.create_commitment(
        &seller,
        &test_hash(&env, 15),
        &100,
    );

    let invocation = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "deactivate_commitment",
        args: (id,).into_val(&env),
        sub_invokes: &[],
    };

    let auths = [MockAuth {
        address: &other_seller,
        invoke: &invocation,
    }];

    env.mock_auths(&auths);

    assert!(client.try_deactivate_commitment(&id).is_err());

    assert!(client.get_commitment(&id).active);
}

// EVENTS AND STORAGE TTL TESTS

#[test]
fn test_bond_deposit_emits_structured_event() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &125);

    let events = env.events().all().filter_by_contract(&contract_id);
    assert_eq!(events.events().len(), 1);
}

#[test]
fn test_seller_persistent_entry_ttl_is_extended() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);

    let key = DataKey::Seller(seller);
    let ttl = env.as_contract(&contract_id, || {
        env.storage().persistent().get_ttl(&key)
    });

    assert!(ttl >= PERSISTENT_TTL_EXTEND_TO);
}

#[test]
fn test_contract_instance_ttl_is_extended() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);

    let ttl = env.as_contract(&contract_id, || {
        env.storage().instance().get_ttl()
    });

    assert!(ttl >= INSTANCE_TTL_EXTEND_TO);
}

fn age_request_related_ttls_to_threshold(env: &Env) {
    env.ledger().with_mut(|ledger| {
        ledger.sequence_number += REQUEST_PERSISTENT_TTL_EXTEND_TO - PERSISTENT_TTL_THRESHOLD;
    });
}

#[test]
fn test_seller_ttl_uses_request_retention_horizon() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let key = DataKey::Seller(seller.clone());

    client.register_seller(&seller);
    let ttl = env.as_contract(&contract_id, || env.storage().persistent().get_ttl(&key));
    assert!(ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);

    client.deposit_bond(&seller, &500);
    let ttl = env.as_contract(&contract_id, || env.storage().persistent().get_ttl(&key));
    assert!(ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);

    client.withdraw_bond(&seller, &200);
    let ttl = env.as_contract(&contract_id, || env.storage().persistent().get_ttl(&key));
    assert!(ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
}

#[test]
fn test_close_request_extends_closure_and_request_related_ttls() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    age_request_related_ttls_to_threshold(&env);
    client.release_request(&request_id);

    let request_key = DataKey::Request(request_id);
    let closure_key = DataKey::Closure(request_id);
    let seller_key = DataKey::Seller(seller.clone());
    let buyer_key = DataKey::BuyerActiveRequests(buyer);
    let (request_ttl, closure_ttl, seller_ttl, buyer_ttl) = env.as_contract(&contract_id, || {
        (
            env.storage().persistent().get_ttl(&request_key),
            env.storage().persistent().get_ttl(&closure_key),
            env.storage().persistent().get_ttl(&seller_key),
            env.storage().persistent().get_ttl(&buyer_key),
        )
    });

    assert!(request_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(closure_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(seller_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(buyer_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::MutualRelease
    );
}

#[test]
fn test_get_request_closure_extends_closure_ttl() {
    let (env, contract_id, buyer, _seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.release_request(&request_id);
    age_request_related_ttls_to_threshold(&env);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::MutualRelease
    );

    let request_key = DataKey::Request(request_id);
    let closure_key = DataKey::Closure(request_id);
    let buyer_key = DataKey::BuyerActiveRequests(buyer);
    let (request_ttl, closure_ttl, buyer_ttl) = env.as_contract(&contract_id, || {
        (
            env.storage().persistent().get_ttl(&request_key),
            env.storage().persistent().get_ttl(&closure_key),
            env.storage().persistent().get_ttl(&buyer_key),
        )
    });

    assert!(closure_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(request_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(buyer_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
}

#[test]
fn test_get_request_extends_request_related_ttls() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    age_request_related_ttls_to_threshold(&env);
    let client = OrbitGuardClient::new(&env, &contract_id);

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );

    let request_key = DataKey::Request(request_id);
    let seller_key = DataKey::Seller(seller);
    let buyer_key = DataKey::BuyerActiveRequests(buyer);
    let (request_ttl, seller_ttl, buyer_ttl) = env.as_contract(&contract_id, || {
        (
            env.storage().persistent().get_ttl(&request_key),
            env.storage().persistent().get_ttl(&seller_key),
            env.storage().persistent().get_ttl(&buyer_key),
        )
    });

    assert!(request_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(seller_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(buyer_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
}

#[test]
fn test_submit_evidence_extends_request_related_ttls() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    age_request_related_ttls_to_threshold(&env);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 201));

    let request_key = DataKey::Request(request_id);
    let seller_key = DataKey::Seller(seller);
    let buyer_key = DataKey::BuyerActiveRequests(buyer);
    let (request_ttl, seller_ttl, buyer_ttl) = env.as_contract(&contract_id, || {
        (
            env.storage().persistent().get_ttl(&request_key),
            env.storage().persistent().get_ttl(&seller_key),
            env.storage().persistent().get_ttl(&buyer_key),
        )
    });

    assert!(request_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(seller_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(buyer_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Submitted
    );
}

#[test]
fn test_dispute_lifecycle_extends_request_related_ttls() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_hash = test_hash(&env, 203);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 202));
    age_request_related_ttls_to_threshold(&env);
    client.challenge_delivery(&buyer, &request_id);

    let request_key = DataKey::Request(request_id);
    let seller_key = DataKey::Seller(seller.clone());
    let buyer_key = DataKey::BuyerActiveRequests(buyer.clone());
    let (request_ttl, seller_ttl, buyer_ttl) = env.as_contract(&contract_id, || {
        (
            env.storage().persistent().get_ttl(&request_key),
            env.storage().persistent().get_ttl(&seller_key),
            env.storage().persistent().get_ttl(&buyer_key),
        )
    });

    assert!(request_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(seller_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(buyer_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );

    age_request_related_ttls_to_threshold(&env);
    client.submit_dispute_response(&seller, &request_id, &response_hash);

    let (request_ttl, seller_ttl, buyer_ttl) = env.as_contract(&contract_id, || {
        (
            env.storage().persistent().get_ttl(&request_key),
            env.storage().persistent().get_ttl(&seller_key),
            env.storage().persistent().get_ttl(&buyer_key),
        )
    });

    assert!(request_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(seller_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert!(buyer_ttl >= REQUEST_PERSISTENT_TTL_EXTEND_TO);
    assert_eq!(
        client.get_request(&request_id).seller_response_hash,
        Some(response_hash)
    );
}

// COLLATERAL ACCOUNTING AND UNLOCK TTL REGRESSION TESTS

#[test]
fn test_withdrawal_cannot_spend_reserved_collateral() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 101), &200);
    client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    assert!(client.try_withdraw_bond(&seller, &301).is_err());
    let info = client.get_seller(&seller);
    assert_eq!(info.total_bond, 500);
    assert_eq!(info.locked_bond, 200);
}

#[test]
fn test_seller_can_withdraw_only_unreserved_collateral() {
    let (env, contract_id, _, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 102), &200);
    client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    client.withdraw_bond(&seller, &300);
    let info = client.get_seller(&seller);
    assert_eq!(info.total_bond, 200);
    assert_eq!(info.locked_bond, 200);
    assert_eq!(token_client.balance(&contract_id), 200);
    assert_eq!(token_client.balance(&seller), 800);
}

#[test]
fn test_three_requests_reserve_exact_collateral() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &700);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 103), &200);

    let buyer_one = Address::generate(&env);
    let buyer_two = Address::generate(&env);
    let buyer_three = Address::generate(&env);
    let deadline = env.ledger().timestamp() + 86_400;
    let first = client.open_request(&buyer_one, &commitment_id, &deadline);
    let second = client.open_request(&buyer_two, &commitment_id, &deadline);
    let third = client.open_request(&buyer_three, &commitment_id, &deadline);

    assert_ne!(first, second);
    assert_ne!(second, third);
    assert_eq!(client.get_seller(&seller).total_bond, 700);
    assert_eq!(client.get_seller(&seller).locked_bond, 600);
}

#[test]
fn test_accepting_one_request_unlocks_only_its_reservation() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &700);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 104), &200);
    let deadline = env.ledger().timestamp() + 86_400;
    let buyer_one = Address::generate(&env);
    let buyer_two = Address::generate(&env);
    let first = client.open_request(&buyer_one, &commitment_id, &deadline);
    let second = client.open_request(&buyer_two, &commitment_id, &deadline);

    client.submit_evidence(&seller, &first, &test_hash(&env, 105));
    client.accept_delivery(&buyer_one, &first);

    assert_eq!(client.get_request(&first).status, RequestStatus::Released);
    assert_eq!(client.get_request(&second).status, RequestStatus::Active);
    assert_eq!(client.get_seller(&seller).total_bond, 700);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_full_compensation_transfers_entire_reserved_bond() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    client.resolve_dispute(&admin, &request_id, &200);

    let info = client.get_seller(&seller);
    assert_eq!(token_client.balance(&buyer), 200);
    assert_eq!(token_client.balance(&contract_id), 300);
    assert_eq!(info.total_bond, 300);
    assert_eq!(info.locked_bond, 0);
    assert_eq!(client.get_request(&request_id).resolved_compensation, Some(200));
}

#[test]
fn test_resolving_one_of_two_disputes_preserves_other_reservation() {
    let (env, contract_id, admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let buyer_one = Address::generate(&env);
    let buyer_two = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 106), &200);
    let deadline = env.ledger().timestamp() + 86_400;
    let first = client.open_request(&buyer_one, &commitment_id, &deadline);
    let second = client.open_request(&buyer_two, &commitment_id, &deadline);
    client.submit_evidence(&seller, &first, &test_hash(&env, 107));
    client.challenge_delivery(&buyer_one, &first);
    client.submit_evidence(&seller, &second, &test_hash(&env, 108));
    client.challenge_delivery(&buyer_two, &second);
    let response_deadline = client.get_request(&first).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    client.resolve_dispute(&admin, &first, &75);

    let info = client.get_seller(&seller);
    assert_eq!(client.get_request(&first).status, RequestStatus::Released);
    assert_eq!(client.get_request(&second).status, RequestStatus::Disputed);
    assert_eq!(info.total_bond, 425);
    assert_eq!(info.locked_bond, 200);
    assert_eq!(token_client.balance(&buyer_one), 75);
    assert_eq!(token_client.balance(&buyer_two), 0);
    assert_eq!(token_client.balance(&contract_id), 425);
}

#[test]
fn test_seller_ttl_remains_extended_after_accepting_delivery() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 109));
    client.accept_delivery(&buyer, &request_id);

    let key = DataKey::Seller(seller);
    let ttl = env.as_contract(&contract_id, || {
        env.storage().persistent().get_ttl(&key)
    });
    assert!(ttl >= PERSISTENT_TTL_EXTEND_TO);
}

// ============================================================
// FINAL SECURITY BOUNDARY AND ARITHMETIC TESTS
// ============================================================

#[test]
fn test_contract_rejects_second_initialization() {
    let (env, contract_id, admin, _, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    assert!(client.try_initialize(&admin, &token_address).is_err());
}

#[test]
fn test_initialization_requires_admin_authorization() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let token_address = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let contract_id = env.register(OrbitGuard, ());
    let client = OrbitGuardClient::new(&env, &contract_id);

    assert!(client.try_initialize(&admin, &token_address).is_err());

    let initialized = env.as_contract(&contract_id, || {
        env.storage().instance().has(&DataKey::Admin)
    });

    assert!(!initialized);
}

#[test]
fn test_evidence_submission_succeeds_at_exact_deadline() {
    let (env, contract_id, _, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let deadline = client.get_request(&request_id).deadline;

    set_ledger_timestamp(&env, deadline);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 101));

    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Submitted);
    assert_eq!(request.submitted_at, Some(deadline));
}

#[test]
fn test_buyer_can_challenge_at_exact_review_deadline() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 102));

    let review_deadline = client.get_request(&request_id).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline);

    client.challenge_delivery(&buyer, &request_id);

    assert_eq!(client.get_request(&request_id).status, RequestStatus::Disputed);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_buyer_can_accept_at_exact_review_deadline() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 103));

    let review_deadline = client.get_request(&request_id).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline);

    client.accept_delivery(&buyer, &request_id);

    assert_eq!(client.get_request(&request_id).status, RequestStatus::Released);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_finalization_rejected_at_exact_review_deadline() {
    let (env, contract_id, _, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 104));

    let review_deadline = client.get_request(&request_id).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline);

    assert!(client.try_finalize_unchallenged(&request_id).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Submitted);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_seller_can_respond_at_exact_dispute_response_deadline() {
    let (env, contract_id, _, _, seller, _, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline);

    let response = test_hash(&env, 105);
    client.submit_dispute_response(&seller, &request_id, &response);

    assert_eq!(
        client.get_request(&request_id).seller_response_hash,
        Some(response)
    );
}

#[test]
fn test_arbitration_rejected_at_exact_response_deadline() {
    let (env, contract_id, admin, _, _, _, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline);

    assert!(client.try_resolve_dispute(&admin, &request_id, &50).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Disputed);
}

#[test]
fn test_deposit_rejects_accounting_overflow_before_transfer() {
    let (env, contract_id, _, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);

    client.register_seller(&seller);

    env.as_contract(&contract_id, || {
        env.storage().persistent().set(
            &DataKey::Seller(seller.clone()),
            &SellerInfo {
                total_bond: i128::MAX,
                locked_bond: 0,
                registered_at: env.ledger().timestamp(),
            },
        );
    });

    let seller_balance_before = token_client.balance(&seller);

    assert!(client.try_deposit_bond(&seller, &1).is_err());

    assert_eq!(token_client.balance(&seller), seller_balance_before);
    assert_eq!(client.get_seller(&seller).total_bond, i128::MAX);
}

#[test]
fn test_commitment_id_overflow_is_rejected() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.register_seller(&seller);

    env.as_contract(&contract_id, || {
        env.storage().instance().set(
            &DataKey::NextCommitmentId,
            &u64::MAX,
        );
    });

    assert!(
        client.try_create_commitment(&seller, &test_hash(&env, 106), &100).is_err()
    );
}

#[test]
fn test_request_id_overflow_does_not_lock_collateral() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let commitment_id =
        client.create_commitment(&seller, &test_hash(&env, 107), &200);

    env.as_contract(&contract_id, || {
        env.storage().instance().set(
            &DataKey::NextRequestId,
            &u64::MAX,
        );
    });

    let deadline = env.ledger().timestamp() + 86_400;

    assert!(
        client.try_open_request(&buyer, &commitment_id, &deadline).is_err()
    );

    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}


#[test]
fn test_active_request_expires_after_deadline_grace_and_unlocks_bond() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let request = client.get_request(&request_id);
    let token_address = env.as_contract(&contract_id, || {
        env.storage().instance().get(&DataKey::BondToken).unwrap()
    });
    let token_client = token::Client::new(&env, &token_address);

    set_ledger_timestamp(&env, request.deadline + DISPUTE_RESPONSE_PERIOD_SECONDS + 1);
    client.expire_active_request(&request_id);

    assert_eq!(client.get_request(&request_id).status, RequestStatus::Released);
    assert_eq!(client.get_request_closure(&request_id), RequestClosure::DeadlineExpired);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_buyer_active_requests(&_buyer), 0);
    assert_eq!(token_client.balance(&contract_id), 500);
}

#[test]
fn test_active_request_cannot_expire_before_grace_period_ends() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let request = client.get_request(&request_id);

    set_ledger_timestamp(&env, request.deadline + DISPUTE_RESPONSE_PERIOD_SECONDS);
    assert!(client.try_expire_active_request(&request_id).is_err());
    assert_eq!(client.get_request(&request_id).status, RequestStatus::Active);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_buyer_can_open_deadline_dispute_without_automatic_slash() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let request = client.get_request(&request_id);
    let token_address = env.as_contract(&contract_id, || {
        env.storage().instance().get(&DataKey::BondToken).unwrap()
    });
    let token_client = token::Client::new(&env, &token_address);

    set_ledger_timestamp(&env, request.deadline + 1);
    client.open_deadline_dispute(&buyer, &request_id);

    let disputed = client.get_request(&request_id);
    assert_eq!(disputed.status, RequestStatus::Disputed);
    assert!(disputed.response_deadline.is_some());
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(token_client.balance(&buyer), 0);
}

#[test]
fn test_deadline_dispute_allows_seller_response_then_arbitration() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let request = client.get_request(&request_id);
    let admin: Address = env.as_contract(&contract_id, || {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    });
    let token_address: Address = env.as_contract(&contract_id, || {
        env.storage().instance().get(&DataKey::BondToken).unwrap()
    });
    let token_client = token::Client::new(&env, &token_address);

    set_ledger_timestamp(&env, request.deadline + 1);
    client.open_deadline_dispute(&buyer, &request_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    client.submit_dispute_response(&seller, &request_id, &test_hash(&env, 111));
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
    assert_eq!(token_client.balance(&buyer), 0);

    set_ledger_timestamp(&env, response_deadline + 1);
    client.resolve_dispute(&admin, &request_id, &50);

    assert_eq!(token_client.balance(&buyer), 50);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 450);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
    assert_eq!(client.get_request_closure(&request_id), RequestClosure::Arbitrated);
}

#[test]
fn test_buyer_active_request_cap_is_enforced_and_released_on_close() {
    let (env, contract_id, _, seller, token_address) = setup();
    let token_admin = token::StellarAssetClient::new(&env, &token_address);
    token_admin.mint(&seller, &2_000);
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &2_000);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 112), &100);
    let deadline = env.ledger().timestamp() + 86_400;

    let mut ids = std::vec::Vec::new();
    for _ in 0..MAX_ACTIVE_REQUESTS_PER_BUYER {
        ids.push(client.open_request(&buyer, &commitment_id, &deadline));
    }
    assert_eq!(client.get_buyer_active_requests(&buyer), MAX_ACTIVE_REQUESTS_PER_BUYER);
    assert!(client.try_open_request(&buyer, &commitment_id, &deadline).is_err());

    // A mutual release decrements the buyer's active-request counter exactly once.
    let first = ids[0];
    client.release_request(&first);
    assert_eq!(client.get_buyer_active_requests(&buyer), MAX_ACTIVE_REQUESTS_PER_BUYER - 1);
    assert!(client.try_release_request(&first).is_err());
    assert_eq!(client.get_buyer_active_requests(&buyer), MAX_ACTIVE_REQUESTS_PER_BUYER - 1);
}

#[test]
fn test_request_deadline_is_capped_at_thirty_days() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 113), &100);
    let too_far = env.ledger().timestamp() + MAX_REQUEST_DURATION_SECONDS + 1;

    assert!(client.try_open_request(&buyer, &commitment_id, &too_far).is_err());
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
}
