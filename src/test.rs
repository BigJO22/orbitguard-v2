#![cfg(test)]

use super::*;

use soroban_sdk::{
    testutils::{
        storage::{Instance as InstanceStorage, Persistent as PersistentStorage},
        Address as _, Events as _, Ledger, MockAuth, MockAuthInvoke,
    },
    token, Address, BytesN, Env, IntoVal,
};

fn setup() -> (Env, Address, Address, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let seller = Address::generate(&env);

    let token_address = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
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

    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 10), &200);

    let request_id =
        client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    (env, contract_id, buyer, seller, request_id)
}

fn setup_disputed_request() -> (Env, Address, Address, Address, Address, Address, u64) {
    let (env, contract_id, admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 90), &200);
    let request_id =
        client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 91));
    client.challenge_delivery(&buyer, &request_id);

    (
        env,
        contract_id,
        admin,
        buyer,
        seller,
        token_address,
        request_id,
    )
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

    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 1), &100);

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

    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 2), &200);

    let request_id =
        client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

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

    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 3), &200);

    let first = client.open_request(
        &buyer_one,
        &commitment_id,
        &(env.ledger().timestamp() + 86_400),
    );
    let second = client.open_request(
        &buyer_two,
        &commitment_id,
        &(env.ledger().timestamp() + 86_400),
    );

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

    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 4), &200);

    client.open_request(
        &buyer_one,
        &commitment_id,
        &(env.ledger().timestamp() + 86_400),
    );

    assert!(client
        .try_open_request(
            &buyer_two,
            &commitment_id,
            &(env.ledger().timestamp() + 86_400)
        )
        .is_err());

    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_buyer_and_seller_release_request() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 5), &200);

    let request_id =
        client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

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

    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 6), &200);

    let request_id =
        client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    client.release_request(&request_id);

    assert!(client.try_release_request(&request_id).is_err());
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_unregistered_seller_cannot_create_commitment() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    assert!(client
        .try_create_commitment(&seller, &test_hash(&env, 7), &100)
        .is_err());
}

#[test]
fn test_buyer_alone_cannot_release_request() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();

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
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_seller_alone_cannot_release_request() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();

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
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_buyer_and_seller_can_authorize_release() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();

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
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();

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
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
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

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_buyer_can_challenge_submitted_delivery() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 23));
    client.challenge_delivery(&buyer, &request_id);

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_evidence_cannot_be_submitted_twice() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 24));

    assert!(client
        .try_submit_evidence(&seller, &request_id, &test_hash(&env, 25))
        .is_err());

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Submitted
    );
}

#[test]
fn test_unchallenged_request_cannot_finalize_during_review_period() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 26));

    assert!(client.try_finalize_unchallenged(&request_id).is_err());
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Submitted
    );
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

    assert!(client
        .try_submit_evidence(&other_seller, &request_id, &test_hash(&env, 31),)
        .is_err());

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

    assert!(client
        .try_submit_evidence(&seller, &request_id, &test_hash(&env, 32),)
        .is_err());

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_stranger_cannot_accept_delivery() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let stranger = Address::generate(&env);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 33));

    assert!(client.try_accept_delivery(&stranger, &request_id).is_err());
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Submitted
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_stranger_cannot_challenge_delivery() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let stranger = Address::generate(&env);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 34));

    assert!(client
        .try_challenge_delivery(&stranger, &request_id)
        .is_err());
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Submitted
    );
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
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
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

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_disputed_request_keeps_collateral_locked() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.submit_evidence(&seller, &request_id, &test_hash(&env, 37));
    client.challenge_delivery(&buyer, &request_id);

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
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
    assert_eq!(
        client.get_request(&request_id).seller_response_hash,
        Some(response)
    );
    assert!(client
        .try_submit_dispute_response(&seller, &request_id, &test_hash(&env, 93))
        .is_err());
}

#[test]
fn test_other_seller_cannot_submit_dispute_response() {
    let (env, contract_id, _admin, _buyer, _seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let other_seller = Address::generate(&env);

    assert!(client
        .try_submit_dispute_response(&other_seller, &request_id, &test_hash(&env, 94))
        .is_err());
    assert_eq!(client.get_request(&request_id).seller_response_hash, None);
}

#[test]
fn test_arbitrator_cannot_resolve_before_response_window_closes() {
    let (env, contract_id, admin, _buyer, _seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);

    assert!(client
        .try_resolve_dispute(&admin, &request_id, &100)
        .is_err());
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
}

#[test]
fn test_non_admin_cannot_resolve_dispute() {
    let (env, contract_id, _admin, _buyer, _seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let stranger = Address::generate(&env);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    assert!(client
        .try_resolve_dispute(&stranger, &request_id, &100)
        .is_err());
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
}

#[test]
fn test_arbitrator_can_award_capped_buyer_compensation() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_disputed_request();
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

    assert!(client
        .try_resolve_dispute(&admin, &request_id, &201)
        .is_err());
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_arbitrator_can_resolve_in_sellers_favour_with_zero_compensation() {
    let (env, contract_id, admin, _buyer, seller, _token, request_id) = setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    client.resolve_dispute(&admin, &request_id, &0);

    assert_eq!(
        client.get_request(&request_id).resolved_compensation,
        Some(0)
    );
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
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
    assert!(client
        .try_resolve_dispute(&admin, &request_id, &50)
        .is_err());
}

// COMMITMENT MANAGEMENT TESTS

#[test]
fn test_seller_can_deactivate_commitment() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    client.register_seller(&seller);

    let id = client.create_commitment(&seller, &test_hash(&env, 11), &100);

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

    let id = client.create_commitment(&seller, &test_hash(&env, 12), &100);

    client.deactivate_commitment(&id);

    assert!(client
        .try_open_request(&buyer, &id, &(env.ledger().timestamp() + 86_400))
        .is_err());
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_existing_request_survives_commitment_deactivation() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let id = client.create_commitment(&seller, &test_hash(&env, 13), &200);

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

    let id = client.create_commitment(&seller, &test_hash(&env, 14), &100);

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

    let id = client.create_commitment(&seller, &test_hash(&env, 15), &100);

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
    let ttl = env.as_contract(&contract_id, || env.storage().persistent().get_ttl(&key));

    assert!(ttl >= PERSISTENT_TTL_EXTEND_TO);
}

#[test]
fn test_contract_instance_ttl_is_extended() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);

    let ttl = env.as_contract(&contract_id, || env.storage().instance().get_ttl());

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
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_disputed_request();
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
    assert_eq!(
        client.get_request(&request_id).resolved_compensation,
        Some(200)
    );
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

// FAILED TOKEN TRANSFER AND MULTI-SELLER COLLATERAL REGRESSION TESTS

#[test]
fn test_failed_deposit_transfer_preserves_accounting_and_balances() {
    let (env, contract_id, _admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);

    client.register_seller(&seller);

    let seller_balance_before = token_client.balance(&seller);
    let contract_balance_before = token_client.balance(&contract_id);
    assert_eq!(seller_balance_before, 1_000);
    assert_eq!(contract_balance_before, 0);

    assert!(client.try_deposit_bond(&seller, &1_001).is_err());

    let info = client.get_seller(&seller);
    assert_eq!(info.total_bond, 0);
    assert_eq!(info.locked_bond, 0);
    assert_eq!(token_client.balance(&seller), seller_balance_before);
    assert_eq!(token_client.balance(&contract_id), contract_balance_before);
}

#[test]
fn test_failed_withdraw_transfer_preserves_accounting_and_balances() {
    let (env, contract_id, _admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let buyer = Address::generate(&env);
    let drain_recipient = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 250), &200);
    let request_id =
        client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    // Remove tokens from the contract without changing OrbitGuard's books so
    // the contract can no longer cover an otherwise valid withdrawal.
    token_client.transfer(&contract_id, &drain_recipient, &400);

    let seller_balance_before = token_client.balance(&seller);
    let contract_balance_before = token_client.balance(&contract_id);
    assert_eq!(seller_balance_before, 500);
    assert_eq!(contract_balance_before, 100);

    // Accounting says the seller has 300 available, but the token transfer fails.
    assert!(client.try_withdraw_bond(&seller, &300).is_err());

    let info = client.get_seller(&seller);
    assert_eq!(info.total_bond, 500);
    assert_eq!(info.locked_bond, 200);
    assert_eq!(token_client.balance(&seller), seller_balance_before);
    assert_eq!(token_client.balance(&contract_id), contract_balance_before);
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
}

#[test]
fn test_failed_resolution_transfer_preserves_accounting_and_dispute_state() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let drain_recipient = Address::generate(&env);

    // Leave only 50 tokens in the contract, less than the requested 75 award.
    token_client.transfer(&contract_id, &drain_recipient, &450);

    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    let contract_balance_before = token_client.balance(&contract_id);
    assert_eq!(contract_balance_before, 50);
    assert_eq!(token_client.balance(&buyer), 0);

    assert!(client
        .try_resolve_dispute(&admin, &request_id, &75)
        .is_err());

    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Disputed);
    assert_eq!(request.resolved_compensation, None);
    assert_eq!(request.resolved_at, None);

    let info = client.get_seller(&seller);
    assert_eq!(info.total_bond, 500);
    assert_eq!(info.locked_bond, 200);
    assert_eq!(token_client.balance(&buyer), 0);
    assert_eq!(token_client.balance(&contract_id), contract_balance_before);
    assert_eq!(token_client.balance(&drain_recipient), 450);
}

#[test]
fn test_multi_seller_accounting_isolation_and_aggregate_balance() {
    let (env, contract_id, admin, seller_one, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let token_admin = token::StellarAssetClient::new(&env, &token_address);
    let seller_two = Address::generate(&env);
    token_admin.mint(&seller_two, &1_000);

    let buyer_one = Address::generate(&env);
    let buyer_two = Address::generate(&env);
    client.register_seller(&seller_one);
    client.register_seller(&seller_two);
    client.deposit_bond(&seller_one, &500);
    client.deposit_bond(&seller_two, &400);

    let commitment_one = client.create_commitment(&seller_one, &test_hash(&env, 251), &200);
    let commitment_two = client.create_commitment(&seller_two, &test_hash(&env, 252), &150);
    let deadline = env.ledger().timestamp() + 86_400;
    let request_one = client.open_request(&buyer_one, &commitment_one, &deadline);
    let request_two = client.open_request(&buyer_two, &commitment_two, &deadline);

    client.submit_evidence(&seller_one, &request_one, &test_hash(&env, 253));
    client.challenge_delivery(&buyer_one, &request_one);
    let response_deadline = client.get_request(&request_one).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);
    client.resolve_dispute(&admin, &request_one, &75);

    let seller_one_info = client.get_seller(&seller_one);
    let seller_two_info = client.get_seller(&seller_two);
    assert_eq!(seller_one_info.total_bond, 425);
    assert_eq!(seller_one_info.locked_bond, 0);
    assert_eq!(seller_two_info.total_bond, 400);
    assert_eq!(seller_two_info.locked_bond, 150);
    assert_eq!(
        client.get_request(&request_two).status,
        RequestStatus::Active
    );
    assert_eq!(token_client.balance(&buyer_one), 75);
    assert_eq!(
        token_client.balance(&contract_id),
        seller_one_info.total_bond + seller_two_info.total_bond
    );

    // The compensated seller can withdraw unreserved collateral without affecting
    // the second seller's accounting.
    client.withdraw_bond(&seller_one, &100);
    let seller_one_info = client.get_seller(&seller_one);
    let seller_two_info = client.get_seller(&seller_two);
    assert_eq!(seller_one_info.total_bond, 325);
    assert_eq!(seller_one_info.locked_bond, 0);
    assert_eq!(seller_two_info.total_bond, 400);
    assert_eq!(seller_two_info.locked_bond, 150);
    assert_eq!(
        token_client.balance(&contract_id),
        seller_one_info.total_bond + seller_two_info.total_bond
    );

    // The second seller can still withdraw only its unreserved collateral.
    client.withdraw_bond(&seller_two, &250);
    let seller_one_info = client.get_seller(&seller_one);
    let seller_two_info = client.get_seller(&seller_two);
    assert_eq!(seller_one_info.total_bond, 325);
    assert_eq!(seller_one_info.locked_bond, 0);
    assert_eq!(seller_two_info.total_bond, 150);
    assert_eq!(seller_two_info.locked_bond, 150);
    assert_eq!(
        token_client.balance(&contract_id),
        seller_one_info.total_bond + seller_two_info.total_bond
    );

    assert!(client.try_withdraw_bond(&seller_two, &1).is_err());
    assert_eq!(client.get_seller(&seller_two).total_bond, 150);
    assert_eq!(client.get_seller(&seller_two).locked_bond, 150);
}

#[test]
fn test_full_compensation_across_multiple_requests() {
    let (env, contract_id, admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let buyer_one = Address::generate(&env);
    let buyer_two = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &400);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 254), &200);
    let deadline = env.ledger().timestamp() + 86_400;
    let request_one = client.open_request(&buyer_one, &commitment_id, &deadline);
    let request_two = client.open_request(&buyer_two, &commitment_id, &deadline);

    client.submit_evidence(&seller, &request_one, &test_hash(&env, 255));
    client.challenge_delivery(&buyer_one, &request_one);
    client.submit_evidence(&seller, &request_two, &test_hash(&env, 241));
    client.challenge_delivery(&buyer_two, &request_two);
    let response_deadline = client.get_request(&request_one).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);

    client.resolve_dispute(&admin, &request_one, &200);
    let seller_info = client.get_seller(&seller);
    assert_eq!(
        client.get_request(&request_one).status,
        RequestStatus::Released
    );
    assert_eq!(
        client.get_request(&request_two).status,
        RequestStatus::Disputed
    );
    assert_eq!(seller_info.total_bond, 200);
    assert_eq!(seller_info.locked_bond, 200);
    assert_eq!(token_client.balance(&buyer_one), 200);
    assert_eq!(token_client.balance(&buyer_two), 0);
    assert_eq!(token_client.balance(&contract_id), 200);

    client.resolve_dispute(&admin, &request_two, &200);
    let seller_info = client.get_seller(&seller);
    assert_eq!(
        client.get_request(&request_two).status,
        RequestStatus::Released
    );
    assert_eq!(seller_info.total_bond, 0);
    assert_eq!(seller_info.locked_bond, 0);
    assert_eq!(token_client.balance(&buyer_one), 200);
    assert_eq!(token_client.balance(&buyer_two), 200);
    assert_eq!(token_client.balance(&contract_id), 0);
}

#[test]
fn test_withdrawal_after_partial_compensation_preserves_remaining_lock() {
    let (env, contract_id, admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let buyer_one = Address::generate(&env);
    let buyer_two = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 242), &200);
    let deadline = env.ledger().timestamp() + 86_400;
    let request_one = client.open_request(&buyer_one, &commitment_id, &deadline);
    let request_two = client.open_request(&buyer_two, &commitment_id, &deadline);

    client.submit_evidence(&seller, &request_one, &test_hash(&env, 243));
    client.challenge_delivery(&buyer_one, &request_one);
    let response_deadline = client.get_request(&request_one).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);
    client.resolve_dispute(&admin, &request_one, &75);

    let seller_info = client.get_seller(&seller);
    assert_eq!(seller_info.total_bond, 425);
    assert_eq!(seller_info.locked_bond, 200);
    assert_eq!(
        client.get_request(&request_two).status,
        RequestStatus::Active
    );
    assert_eq!(token_client.balance(&contract_id), 425);

    // Available collateral is 225; one more than that must fail.
    assert!(client.try_withdraw_bond(&seller, &226).is_err());
    let seller_info = client.get_seller(&seller);
    assert_eq!(seller_info.total_bond, 425);
    assert_eq!(seller_info.locked_bond, 200);
    assert_eq!(token_client.balance(&contract_id), 425);

    client.withdraw_bond(&seller, &225);
    let seller_info = client.get_seller(&seller);
    assert_eq!(seller_info.total_bond, 200);
    assert_eq!(seller_info.locked_bond, 200);
    assert_eq!(token_client.balance(&contract_id), 200);
    assert_eq!(
        client.get_request(&request_two).status,
        RequestStatus::Active
    );
}

#[test]
fn test_seller_ttl_remains_extended_after_accepting_delivery() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 109));
    client.accept_delivery(&buyer, &request_id);

    let key = DataKey::Seller(seller);
    let ttl = env.as_contract(&contract_id, || env.storage().persistent().get_ttl(&key));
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
    let token_address = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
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

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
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

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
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
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Submitted
    );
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

    assert!(client
        .try_resolve_dispute(&admin, &request_id, &50)
        .is_err());
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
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
        env.storage()
            .instance()
            .set(&DataKey::NextCommitmentId, &u64::MAX);
    });

    assert!(client
        .try_create_commitment(&seller, &test_hash(&env, 106), &100)
        .is_err());
}

#[test]
fn test_request_id_overflow_does_not_lock_collateral() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 107), &200);

    env.as_contract(&contract_id, || {
        env.storage()
            .instance()
            .set(&DataKey::NextRequestId, &u64::MAX);
    });

    let deadline = env.ledger().timestamp() + 86_400;

    assert!(client
        .try_open_request(&buyer, &commitment_id, &deadline)
        .is_err());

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

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DeadlineExpired
    );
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
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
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
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::Arbitrated
    );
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
    assert_eq!(
        client.get_buyer_active_requests(&buyer),
        MAX_ACTIVE_REQUESTS_PER_BUYER
    );
    assert!(client
        .try_open_request(&buyer, &commitment_id, &deadline)
        .is_err());

    // A mutual release decrements the buyer's active-request counter exactly once.
    let first = ids[0];
    client.release_request(&first);
    assert_eq!(
        client.get_buyer_active_requests(&buyer),
        MAX_ACTIVE_REQUESTS_PER_BUYER - 1
    );
    assert!(client.try_release_request(&first).is_err());
    assert_eq!(
        client.get_buyer_active_requests(&buyer),
        MAX_ACTIVE_REQUESTS_PER_BUYER - 1
    );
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

    assert!(client
        .try_open_request(&buyer, &commitment_id, &too_far)
        .is_err());
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
}

// UNIFIED HARDENING TESTS

fn assert_contract_error<T, E>(
    result: Result<Result<T, E>, Result<soroban_sdk::Error, soroban_sdk::InvokeError>>,
    code: u32,
) {
    assert_eq!(
        result.err().and_then(|e| e.ok()),
        Some(soroban_sdk::Error::from_contract_error(code))
    );
}

fn assert_orbit_event(env: &Env, contract_id: &Address, expected: OrbitEvent) {
    use soroban_sdk::Event as _;
    let events = env.events().all().filter_by_contract(contract_id);
    assert!(
        events.events().contains(&expected.to_xdr(env, contract_id)),
        "event not found; expected {:?}, got {:?}",
        expected.to_xdr(env, contract_id),
        events.events()
    );
}

fn persistent_ttl(env: &Env, contract_id: &Address, key: &DataKey) -> u32 {
    env.as_contract(contract_id, || env.storage().persistent().get_ttl(key))
}

// H1: DISPUTE TIMEOUT LIVENESS

#[test]
fn test_disputed_request_expires_after_grace_with_zero_compensation() {
    let (env, contract_id, _admin, buyer, seller, token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    let timeout_at = response_deadline + DISPUTE_RESOLUTION_GRACE_SECONDS;

    set_ledger_timestamp(&env, timeout_at + 1);
    client.expire_disputed_request(&request_id);

    assert_orbit_event(
        &env,
        &contract_id,
        OrbitEvent {
            action: Symbol::new(&env, "dispute_timeout"),
            actor: seller.clone(),
            object_id: request_id,
            amount: 0,
        },
    );
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
    assert_eq!(client.get_request(&request_id).resolved_compensation, None);
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DisputeTimeout
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
    assert_eq!(token_client.balance(&buyer), 0);
    assert_eq!(token_client.balance(&contract_id), 500);
}

#[test]
fn test_dispute_cannot_expire_at_exact_grace_boundary() {
    let (env, contract_id, _admin, _buyer, seller, _token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    let timeout_at = response_deadline + DISPUTE_RESOLUTION_GRACE_SECONDS;

    set_ledger_timestamp(&env, timeout_at - 1);
    assert_contract_error(client.try_expire_disputed_request(&request_id), 31);

    set_ledger_timestamp(&env, timeout_at);
    assert_contract_error(client.try_expire_disputed_request(&request_id), 31);
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_admin_can_arbitrate_until_exact_grace_boundary() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    let timeout_at = response_deadline + DISPUTE_RESOLUTION_GRACE_SECONDS;

    set_ledger_timestamp(&env, timeout_at);
    client.resolve_dispute(&admin, &request_id, &75);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::Arbitrated
    );
    assert_eq!(token_client.balance(&buyer), 75);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 425);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
}

#[test]
fn test_dispute_timeout_cannot_race_admin_resolution() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    let timeout_at = response_deadline + DISPUTE_RESOLUTION_GRACE_SECONDS;

    set_ledger_timestamp(&env, timeout_at + 1);
    client.expire_disputed_request(&request_id);
    assert_contract_error(client.try_resolve_dispute(&admin, &request_id, &50), 22);
    assert_contract_error(client.try_expire_disputed_request(&request_id), 22);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DisputeTimeout
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(token_client.balance(&buyer), 0);
    assert_eq!(token_client.balance(&contract_id), 500);
}

#[test]
fn test_admin_resolution_prevents_subsequent_dispute_timeout() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    let timeout_at = response_deadline + DISPUTE_RESOLUTION_GRACE_SECONDS;

    set_ledger_timestamp(&env, timeout_at + 1);
    client.resolve_dispute(&admin, &request_id, &60);
    assert_contract_error(client.try_expire_disputed_request(&request_id), 22);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::Arbitrated
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 440);
    assert_eq!(token_client.balance(&buyer), 60);
    assert_eq!(token_client.balance(&contract_id), 440);
}

#[test]
fn test_deadline_dispute_reaches_timeout_without_admin() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_address: Address = env.as_contract(&contract_id, || {
        env.storage().instance().get(&DataKey::BondToken).unwrap()
    });
    let token_client = token::Client::new(&env, &token_address);
    let deadline = client.get_request(&request_id).deadline;

    set_ledger_timestamp(&env, deadline + 1);
    client.open_deadline_dispute(&buyer, &request_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(
        &env,
        response_deadline + DISPUTE_RESOLUTION_GRACE_SECONDS + 1,
    );
    client.expire_disputed_request(&request_id);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DisputeTimeout
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(token_client.balance(&buyer), 0);
    assert_eq!(token_client.balance(&contract_id), 500);
}

#[test]
fn test_seller_response_does_not_extend_arbitration_grace() {
    let (env, contract_id, _admin, _buyer, seller, _token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    let timeout_at = response_deadline + DISPUTE_RESOLUTION_GRACE_SECONDS;

    client.submit_dispute_response(&seller, &request_id, &test_hash(&env, 210));
    set_ledger_timestamp(&env, timeout_at);
    assert_contract_error(client.try_expire_disputed_request(&request_id), 31);

    set_ledger_timestamp(&env, timeout_at + 1);
    client.expire_disputed_request(&request_id);
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DisputeTimeout
    );
}

// H2: PERMISSIONLESS TTL REFRESH

#[test]
fn test_refresh_seller_ttl_is_permissionless_and_preserves_bond() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 211), &100);
    age_request_related_ttls_to_threshold(&env);

    env.mock_auths(&[]);
    client.refresh_seller_ttl(&seller);

    let info = client.get_seller(&seller);
    assert_eq!(info.total_bond, 500);
    assert_eq!(info.locked_bond, 0);
    assert!(client.get_commitment(&commitment_id).active);
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Seller(seller))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
}

#[test]
fn test_refresh_commitment_ttl_is_permissionless_and_preserves_active_flag() {
    let (env, contract_id, _, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 212), &100);
    age_request_related_ttls_to_threshold(&env);

    env.mock_auths(&[]);
    client.refresh_commitment_ttl(&commitment_id);

    let commitment = client.get_commitment(&commitment_id);
    assert!(commitment.active);
    assert_eq!(commitment.terms_hash, test_hash(&env, 212));
    assert_eq!(commitment.bond_per_request, 100);
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Commitment(commitment_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
}

#[test]
fn test_refresh_request_ttl_extends_full_footprint() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    age_request_related_ttls_to_threshold(&env);

    env.mock_auths(&[]);
    client.refresh_request_ttl(&request_id);

    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Request(request_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Seller(seller.clone()))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::BuyerActiveRequests(buyer))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_refresh_request_ttl_extends_closure_when_present() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.release_request(&request_id);
    age_request_related_ttls_to_threshold(&env);

    env.mock_auths(&[]);
    client.refresh_request_ttl(&request_id);

    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Closure(request_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Request(request_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Seller(seller))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::BuyerActiveRequests(buyer))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::MutualRelease
    );
}

#[test]
fn test_refresh_closure_ttl_extends_closure_and_request() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.release_request(&request_id);
    age_request_related_ttls_to_threshold(&env);

    env.mock_auths(&[]);
    client.refresh_closure_ttl(&request_id);

    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Closure(request_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Request(request_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Seller(seller))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::BuyerActiveRequests(buyer))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::MutualRelease
    );
}

#[test]
fn test_refresh_functions_reject_missing_entries() {
    let (env, contract_id, _, _, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);

    assert_contract_error(client.try_refresh_seller_ttl(&Address::generate(&env)), 4);
    assert_contract_error(client.try_refresh_commitment_ttl(&99), 9);
    assert_contract_error(client.try_refresh_request_ttl(&99), 10);
    assert_contract_error(client.try_refresh_closure_ttl(&99), 29);
}

#[test]
fn test_refresh_functions_do_not_bypass_withdraw_auth() {
    let (env, contract_id, _, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 213), &100);
    age_request_related_ttls_to_threshold(&env);

    env.mock_auths(&[]);
    client.refresh_seller_ttl(&seller);
    client.refresh_commitment_ttl(&commitment_id);

    assert!(client.try_withdraw_bond(&seller, &100).is_err());
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(
        token::Client::new(&env, &token_address).balance(&seller),
        500
    );

    env.mock_all_auths();
    client.withdraw_bond(&seller, &100);
    assert_eq!(client.get_seller(&seller).total_bond, 400);
}

// H4: COMMITMENT TTL ALIGNMENT

#[test]
fn test_commitment_ttl_uses_request_retention_horizon() {
    assert_eq!(PERSISTENT_TTL_EXTEND_TO, REQUEST_PERSISTENT_TTL_EXTEND_TO);
    let (env, contract_id, buyer, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 220), &200);
    let commitment_key = DataKey::Commitment(commitment_id);

    assert!(
        persistent_ttl(&env, &contract_id, &commitment_key) >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );

    age_request_related_ttls_to_threshold(&env);
    client.refresh_commitment_ttl(&commitment_id);
    assert!(
        persistent_ttl(&env, &contract_id, &commitment_key) >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );

    client.deactivate_commitment(&commitment_id);
    assert!(
        persistent_ttl(&env, &contract_id, &commitment_key) >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    client.activate_commitment(&commitment_id);
    assert!(
        persistent_ttl(&env, &contract_id, &commitment_key) >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );

    client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    assert!(
        persistent_ttl(&env, &contract_id, &commitment_key) >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );

    age_request_related_ttls_to_threshold(&env);
    client.get_commitment(&commitment_id);
    assert!(
        persistent_ttl(&env, &contract_id, &commitment_key) >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
}

#[test]
fn test_commitment_survives_request_dormancy_horizon() {
    let (env, contract_id, buyer, seller, _) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 221), &200);

    age_request_related_ttls_to_threshold(&env);
    let request_id =
        client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    assert!(client.get_commitment(&commitment_id).active);
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Commitment(commitment_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
}

// CENTRALIZED CLOSURE COMPENSATION INVARIANT

#[test]
fn test_close_request_rejects_compensation_exceeding_reserved_bond() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let mut request: ProtectedRequest = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap()
    });
    let excessive = request.reserved_bond + 1;

    assert_eq!(
        env.try_as_contract::<_, soroban_sdk::Error>(&contract_id, || {
            OrbitGuard::close_request(
                &env,
                &mut request,
                RequestClosure::MutualRelease,
                seller.clone(),
                excessive,
                "request_release",
            );
        }),
        Err(Ok(soroban_sdk::Error::from_contract_error(25)))
    );
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
}

#[test]
fn test_close_request_rejects_negative_compensation() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let mut request: ProtectedRequest = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap()
    });

    assert_eq!(
        env.try_as_contract::<_, soroban_sdk::Error>(&contract_id, || {
            OrbitGuard::close_request(
                &env,
                &mut request,
                RequestClosure::MutualRelease,
                seller.clone(),
                -1,
                "request_release",
            );
        }),
        Err(Ok(soroban_sdk::Error::from_contract_error(25)))
    );
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
}

#[test]
fn test_close_request_rejects_invalid_source_status_for_every_closure() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let stored_request: ProtectedRequest = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap()
    });

    let cases = [
        (RequestClosure::BuyerAccepted, RequestStatus::Active),
        (RequestClosure::BuyerAccepted, RequestStatus::Disputed),
        (RequestClosure::BuyerAccepted, RequestStatus::Released),
        (
            RequestClosure::UnchallengedFinalization,
            RequestStatus::Active,
        ),
        (
            RequestClosure::UnchallengedFinalization,
            RequestStatus::Disputed,
        ),
        (
            RequestClosure::UnchallengedFinalization,
            RequestStatus::Released,
        ),
        (RequestClosure::MutualRelease, RequestStatus::Submitted),
        (RequestClosure::MutualRelease, RequestStatus::Disputed),
        (RequestClosure::MutualRelease, RequestStatus::Released),
        (RequestClosure::DeadlineExpired, RequestStatus::Submitted),
        (RequestClosure::DeadlineExpired, RequestStatus::Disputed),
        (RequestClosure::DeadlineExpired, RequestStatus::Released),
        (RequestClosure::Arbitrated, RequestStatus::Active),
        (RequestClosure::Arbitrated, RequestStatus::Submitted),
        (RequestClosure::Arbitrated, RequestStatus::Released),
        (RequestClosure::DisputeTimeout, RequestStatus::Active),
        (RequestClosure::DisputeTimeout, RequestStatus::Submitted),
        (RequestClosure::DisputeTimeout, RequestStatus::Released),
    ];

    for (closure, invalid_status) in cases {
        let mut request = stored_request.clone();
        request.status = invalid_status;
        assert_eq!(
            env.try_as_contract::<_, soroban_sdk::Error>(&contract_id, || {
                OrbitGuard::close_request(
                    &env,
                    &mut request,
                    closure,
                    seller.clone(),
                    0,
                    "invalid_transition",
                );
            }),
            Err(Ok(soroban_sdk::Error::from_contract_error(29)))
        );
    }

    assert_eq!(client.get_request(&request_id), stored_request);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_buyer_active_requests(&buyer), 1);
    assert!(!env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .has(&DataKey::Closure(request_id))
    }));
}

#[test]
fn test_close_request_rejects_positive_compensation_for_non_arbitrated_closures() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let stored_request: ProtectedRequest = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::Request(request_id))
            .unwrap()
    });

    let cases = [
        (RequestClosure::BuyerAccepted, RequestStatus::Submitted),
        (
            RequestClosure::UnchallengedFinalization,
            RequestStatus::Submitted,
        ),
        (RequestClosure::MutualRelease, RequestStatus::Active),
        (RequestClosure::DeadlineExpired, RequestStatus::Active),
        (RequestClosure::DisputeTimeout, RequestStatus::Disputed),
    ];

    for (closure, valid_status) in cases {
        for compensation in [1, stored_request.reserved_bond] {
            let mut request = stored_request.clone();
            request.status = valid_status;
            assert_eq!(
                env.try_as_contract::<_, soroban_sdk::Error>(&contract_id, || {
                    OrbitGuard::close_request(
                        &env,
                        &mut request,
                        closure,
                        seller.clone(),
                        compensation,
                        "invalid_compensation",
                    );
                }),
                Err(Ok(soroban_sdk::Error::from_contract_error(25)))
            );
        }
    }

    assert_eq!(client.get_request(&request_id), stored_request);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_buyer_active_requests(&buyer), 1);
    assert!(!env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .has(&DataKey::Closure(request_id))
    }));
}

// EVENT AMOUNT SEMANTICS

#[test]
fn test_close_event_amount_schema_is_consistent() {
    let (env, contract_id, admin, seller, _token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &1_000);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 230), &100);

    let r1 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    assert_orbit_event(
        &env,
        &contract_id,
        OrbitEvent {
            action: Symbol::new(&env, "request_open"),
            actor: buyer.clone(),
            object_id: r1,
            amount: 100,
        },
    );
    client.submit_evidence(&seller, &r1, &test_hash(&env, 231));
    client.accept_delivery(&buyer, &r1);
    assert_orbit_event(
        &env,
        &contract_id,
        OrbitEvent {
            action: Symbol::new(&env, "delivery_accept"),
            actor: buyer.clone(),
            object_id: r1,
            amount: 0,
        },
    );

    let r2 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.release_request(&r2);
    assert_orbit_event(
        &env,
        &contract_id,
        OrbitEvent {
            action: Symbol::new(&env, "request_release"),
            actor: buyer.clone(),
            object_id: r2,
            amount: 0,
        },
    );

    let r3 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &r3, &test_hash(&env, 232));
    let review_deadline = client.get_request(&r3).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline + 1);
    client.finalize_unchallenged(&r3);
    assert_orbit_event(
        &env,
        &contract_id,
        OrbitEvent {
            action: Symbol::new(&env, "request_finalize"),
            actor: seller.clone(),
            object_id: r3,
            amount: 0,
        },
    );

    let r4 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &r4, &test_hash(&env, 233));
    client.challenge_delivery(&buyer, &r4);
    let response_deadline = client.get_request(&r4).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);
    client.resolve_dispute(&admin, &r4, &40);
    assert_orbit_event(
        &env,
        &contract_id,
        OrbitEvent {
            action: Symbol::new(&env, "dispute_resolve"),
            actor: admin.clone(),
            object_id: r4,
            amount: 40,
        },
    );

    let r5 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    let deadline5 = client.get_request(&r5).deadline;
    set_ledger_timestamp(&env, deadline5 + DISPUTE_RESPONSE_PERIOD_SECONDS + 1);
    client.expire_active_request(&r5);
    assert_orbit_event(
        &env,
        &contract_id,
        OrbitEvent {
            action: Symbol::new(&env, "request_expire"),
            actor: seller.clone(),
            object_id: r5,
            amount: 0,
        },
    );

    let r6 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    let deadline6 = client.get_request(&r6).deadline;
    set_ledger_timestamp(&env, deadline6 + 1);
    client.open_deadline_dispute(&buyer, &r6);
    let response_deadline6 = client.get_request(&r6).response_deadline.unwrap();
    set_ledger_timestamp(
        &env,
        response_deadline6 + DISPUTE_RESOLUTION_GRACE_SECONDS + 1,
    );
    client.expire_disputed_request(&r6);
    assert_orbit_event(
        &env,
        &contract_id,
        OrbitEvent {
            action: Symbol::new(&env, "dispute_timeout"),
            actor: seller,
            object_id: r6,
            amount: 0,
        },
    );
}

// ERROR HANDLING

#[test]
fn test_submit_dispute_response_after_window_returns_response_expired() {
    let (env, contract_id, _admin, _buyer, seller, _token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();

    set_ledger_timestamp(&env, response_deadline + 1);
    assert_contract_error(
        client.try_submit_dispute_response(&seller, &request_id, &test_hash(&env, 240)),
        30,
    );
}

#[test]
fn test_resolve_dispute_during_response_window_keeps_window_active_error() {
    let (env, contract_id, admin, _buyer, _seller, _token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();

    set_ledger_timestamp(&env, response_deadline);
    assert_contract_error(client.try_resolve_dispute(&admin, &request_id, &10), 23);
}

#[test]
fn test_error_codes_1_to_31_are_stable() {
    let expected = [
        (Error::AlreadyInitialized, 1),
        (Error::NotInitialized, 2),
        (Error::AlreadyRegistered, 3),
        (Error::NotRegistered, 4),
        (Error::InvalidAmount, 5),
        (Error::InsufficientAvailableBond, 6),
        (Error::InsufficientLockedBond, 7),
        (Error::ArithmeticError, 8),
        (Error::CommitmentNotFound, 9),
        (Error::RequestNotFound, 10),
        (Error::RequestNotActive, 11),
        (Error::CommitmentInactive, 12),
        (Error::UnauthorizedCommitment, 13),
        (Error::InvalidDeadline, 14),
        (Error::EvidenceAlreadySubmitted, 15),
        (Error::EvidenceNotSubmitted, 16),
        (Error::SubmissionDeadlinePassed, 17),
        (Error::ReviewPeriodActive, 18),
        (Error::UnauthorizedBuyer, 19),
        (Error::ReviewPeriodExpired, 20),
        (Error::UnauthorizedArbitrator, 21),
        (Error::DisputeNotActive, 22),
        (Error::DisputeResponseWindowActive, 23),
        (Error::ResponseAlreadySubmitted, 24),
        (Error::InvalidCompensation, 25),
        (Error::DeadlineTooFar, 26),
        (Error::BuyerRequestLimit, 27),
        (Error::CounterOverflow, 28),
        (Error::InvalidClosure, 29),
        (Error::DisputeResponseWindowExpired, 30),
        (Error::DisputeArbitrationGraceActive, 31),
    ];

    for (variant, code) in expected {
        let sdk_error: soroban_sdk::Error = variant.into();
        assert_eq!(sdk_error.get_code(), code);
    }
}

// MIGRATION COMPATIBILITY

#[test]
fn test_legacy_v1_shaped_request_closes_via_dispute_timeout() {
    let (env, contract_id, _admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);

    let now = env.ledger().timestamp();
    let request_id = 1;
    let legacy_request = ProtectedRequest {
        id: request_id,
        commitment_id: 99,
        buyer: buyer.clone(),
        seller: seller.clone(),
        reserved_bond: 200,
        status: RequestStatus::Disputed,
        created_at: now,
        deadline: now + 86_400,
        evidence_hash: None,
        submitted_at: None,
        review_deadline: None,
        response_deadline: Some(
            now + 86_400 + REVIEW_PERIOD_SECONDS + DISPUTE_RESPONSE_PERIOD_SECONDS,
        ),
        seller_response_hash: None,
        resolved_compensation: None,
        resolved_at: None,
    };

    // Simulate records with V1's 100_000-ledger TTL and no buyer counter or closure.
    env.ledger().with_mut(|ledger| {
        ledger.sequence_number += REQUEST_PERSISTENT_TTL_EXTEND_TO - PERSISTENT_TTL_THRESHOLD;
    });
    env.as_contract(&contract_id, || {
        let seller_key = DataKey::Seller(seller.clone());
        env.storage().persistent().set(
            &seller_key,
            &SellerInfo {
                total_bond: 500,
                locked_bond: 200,
                registered_at: now,
            },
        );
        let request_key = DataKey::Request(request_id);
        env.storage()
            .persistent()
            .set(&request_key, &legacy_request);
        env.storage()
            .persistent()
            .extend_ttl(&request_key, PERSISTENT_TTL_THRESHOLD, 100_000);
        env.storage()
            .persistent()
            .extend_ttl(&seller_key, PERSISTENT_TTL_THRESHOLD, 100_000);
    });
    assert!(!env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .has(&DataKey::BuyerActiveRequests(buyer.clone()))
    }));
    assert!(!env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .has(&DataKey::Closure(request_id))
    }));

    let timeout_at = legacy_request.response_deadline.unwrap() + DISPUTE_RESOLUTION_GRACE_SECONDS;
    set_ledger_timestamp(&env, timeout_at + 1);
    client.expire_disputed_request(&request_id);

    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DisputeTimeout
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(
        token::Client::new(&env, &token_address).balance(&contract_id),
        500
    );
    assert!(!env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .has(&DataKey::BuyerActiveRequests(buyer))
    }));
    // Soroban extend_ttl only acts once current_ttl <= threshold, so a legacy
    // entry keeps its 100_000-ledger horizon until it ages to the threshold.
    assert_eq!(
        persistent_ttl(&env, &contract_id, &DataKey::Request(request_id)),
        100_000
    );
    env.ledger().with_mut(|ledger| {
        ledger.sequence_number += 100_000 - PERSISTENT_TTL_THRESHOLD;
    });
    client.refresh_request_ttl(&request_id);
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Request(request_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
}

#[test]
fn test_all_v1_public_entrypoints_present() {
    let (env, contract_id, admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    assert_contract_error(client.try_initialize(&admin, &token_address), 1);
    client.register_seller(&seller);
    assert_eq!(client.get_seller(&seller).total_bond, 0);
    client.deposit_bond(&seller, &1_000);
    client.withdraw_bond(&seller, &100);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 250), &100);
    assert!(client.get_commitment(&commitment_id).active);
    client.deactivate_commitment(&commitment_id);
    assert!(!client.get_commitment(&commitment_id).active);
    client.activate_commitment(&commitment_id);
    assert!(client.get_commitment(&commitment_id).active);

    let r1 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    assert_eq!(client.get_request(&r1).status, RequestStatus::Active);
    client.release_request(&r1);

    let r2 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &r2, &test_hash(&env, 251));
    client.accept_delivery(&buyer, &r2);

    let r3 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &r3, &test_hash(&env, 252));
    client.challenge_delivery(&buyer, &r3);
    client.submit_dispute_response(&seller, &r3, &test_hash(&env, 253));
    let response_deadline = client.get_request(&r3).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);
    client.resolve_dispute(&admin, &r3, &10);

    let r4 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &r4, &test_hash(&env, 254));
    let review_deadline = client.get_request(&r4).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline + 1);
    client.finalize_unchallenged(&r4);

    assert_eq!(client.get_seller(&seller).locked_bond, 0);
}

#[test]
fn test_v2_and_new_public_entrypoints_present() {
    let (env, contract_id, _admin, seller, _token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 60), &100);
    let r1 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    assert_eq!(client.get_buyer_active_requests(&buyer), 1);

    let deadline1 = client.get_request(&r1).deadline;
    set_ledger_timestamp(&env, deadline1 + 1);
    client.open_deadline_dispute(&buyer, &r1);
    let response_deadline1 = client.get_request(&r1).response_deadline.unwrap();
    set_ledger_timestamp(
        &env,
        response_deadline1 + DISPUTE_RESOLUTION_GRACE_SECONDS + 1,
    );
    client.expire_disputed_request(&r1);
    assert_eq!(
        client.get_request_closure(&r1),
        RequestClosure::DisputeTimeout
    );

    let r2 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    let deadline2 = client.get_request(&r2).deadline;
    set_ledger_timestamp(&env, deadline2 + DISPUTE_RESPONSE_PERIOD_SECONDS + 1);
    client.expire_active_request(&r2);
    assert_eq!(
        client.get_request_closure(&r2),
        RequestClosure::DeadlineExpired
    );

    env.mock_auths(&[]);
    client.refresh_seller_ttl(&seller);
    client.refresh_commitment_ttl(&commitment_id);
    client.refresh_request_ttl(&r2);
    client.refresh_closure_ttl(&r2);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
}

// M-1: BOUNDED DEADLINE DISPUTE OPENING AND STRICT NO-AUTH PERMISSIONLESS CALLS

fn set_strict_auth(
    env: &Env,
    contract_id: &Address,
    address: &Address,
    fn_name: &str,
    args: soroban_sdk::Vec<soroban_sdk::Val>,
) {
    env.mock_auths(&[MockAuth {
        address,
        invoke: &MockAuthInvoke {
            contract: contract_id,
            fn_name,
            args,
            sub_invokes: &[],
        },
    }]);
}

#[test]
fn test_deadline_dispute_opens_shortly_after_original_deadline() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let deadline = client.get_request(&request_id).deadline;
    let token_address: Address = env.as_contract(&contract_id, || {
        env.storage().instance().get(&DataKey::BondToken).unwrap()
    });
    let token_client = token::Client::new(&env, &token_address);

    set_ledger_timestamp(&env, deadline + 1);
    set_strict_auth(
        &env,
        &contract_id,
        &buyer,
        "open_deadline_dispute",
        (&buyer, &request_id).into_val(&env),
    );
    client.open_deadline_dispute(&buyer, &request_id);

    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Disputed);
    assert_eq!(
        request.response_deadline,
        Some(deadline + 1 + DISPUTE_RESPONSE_PERIOD_SECONDS)
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(token_client.balance(&buyer), 0);
    assert_eq!(token_client.balance(&contract_id), 500);
}

#[test]
fn test_deadline_dispute_opens_at_exact_active_expiry_boundary() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let deadline = client.get_request(&request_id).deadline;
    let expiry = deadline + DISPUTE_RESPONSE_PERIOD_SECONDS;

    set_ledger_timestamp(&env, expiry);
    assert_contract_error(client.try_expire_active_request(&request_id), 14);
    client.open_deadline_dispute(&buyer, &request_id);

    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Disputed);
    assert_eq!(
        request.response_deadline,
        Some(expiry + DISPUTE_RESPONSE_PERIOD_SECONDS)
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);

    // Once disputed at the boundary, active expiry can no longer close it; the
    // existing response + arbitration grace runs from the new response_deadline.
    set_ledger_timestamp(&env, expiry + 1);
    assert_contract_error(client.try_expire_active_request(&request_id), 11);
    let timeout_at = request.response_deadline.unwrap() + DISPUTE_RESOLUTION_GRACE_SECONDS;
    set_ledger_timestamp(&env, timeout_at);
    assert_contract_error(client.try_expire_disputed_request(&request_id), 31);
    set_ledger_timestamp(&env, timeout_at + 1);
    client.expire_disputed_request(&request_id);
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DisputeTimeout
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
}

#[test]
fn test_deadline_dispute_rejected_after_active_expiry_boundary() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_address: Address = env.as_contract(&contract_id, || {
        env.storage().instance().get(&DataKey::BondToken).unwrap()
    });
    let token_client = token::Client::new(&env, &token_address);
    let expiry = client.get_request(&request_id).deadline + DISPUTE_RESPONSE_PERIOD_SECONDS;

    set_ledger_timestamp(&env, expiry + 1);
    assert_contract_error(client.try_open_deadline_dispute(&buyer, &request_id), 17);
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);

    client.expire_active_request(&request_id);
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DeadlineExpired
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
    assert_eq!(token_client.balance(&buyer), 0);
    assert_eq!(token_client.balance(&contract_id), 500);
}

#[test]
fn test_expiry_boundary_transaction_orders_are_consistent() {
    let (env_a, contract_a, buyer_a, seller_a, request_a) = setup_active_request();
    let client_a = OrbitGuardClient::new(&env_a, &contract_a);
    let expiry_a = client_a.get_request(&request_a).deadline + DISPUTE_RESPONSE_PERIOD_SECONDS;
    set_ledger_timestamp(&env_a, expiry_a + 1);
    client_a.expire_active_request(&request_a);
    assert_contract_error(client_a.try_open_deadline_dispute(&buyer_a, &request_a), 11);

    let (env_b, contract_b, buyer_b, seller_b, request_b) = setup_active_request();
    let client_b = OrbitGuardClient::new(&env_b, &contract_b);
    let expiry_b = client_b.get_request(&request_b).deadline + DISPUTE_RESPONSE_PERIOD_SECONDS;
    set_ledger_timestamp(&env_b, expiry_b + 1);
    assert_contract_error(client_b.try_open_deadline_dispute(&buyer_b, &request_b), 17);
    client_b.expire_active_request(&request_b);

    for (client, buyer, seller, request_id) in [
        (&client_a, &buyer_a, &seller_a, request_a),
        (&client_b, &buyer_b, &seller_b, request_b),
    ] {
        assert_eq!(
            client.get_request(&request_id).status,
            RequestStatus::Released
        );
        assert_eq!(
            client.get_request_closure(&request_id),
            RequestClosure::DeadlineExpired
        );
        assert_eq!(client.get_seller(seller).locked_bond, 0);
        assert_eq!(client.get_seller(seller).total_bond, 500);
        assert_eq!(client.get_buyer_active_requests(buyer), 0);
    }
}

#[test]
fn test_expire_disputed_request_requires_no_auth() {
    let (env, contract_id, _admin, buyer, seller, token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let timeout_at = client.get_request(&request_id).response_deadline.unwrap()
        + DISPUTE_RESOLUTION_GRACE_SECONDS;

    set_ledger_timestamp(&env, timeout_at + 1);
    env.mock_auths(&[]);
    client.expire_disputed_request(&request_id);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DisputeTimeout
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
    assert_eq!(token_client.balance(&buyer), 0);
    assert_eq!(token_client.balance(&contract_id), 500);
}

#[test]
fn test_expire_active_request_requires_no_auth() {
    let (env, contract_id, buyer, seller, token_address, request_id) = {
        let (env, contract_id, buyer, seller, request_id) = setup_active_request();
        let token_address: Address = env.as_contract(&contract_id, || {
            env.storage().instance().get(&DataKey::BondToken).unwrap()
        });
        (env, contract_id, buyer, seller, token_address, request_id)
    };
    let client = OrbitGuardClient::new(&env, &contract_id);
    let token_client = token::Client::new(&env, &token_address);
    let expiry = client.get_request(&request_id).deadline + DISPUTE_RESPONSE_PERIOD_SECONDS;

    set_ledger_timestamp(&env, expiry + 1);
    env.mock_auths(&[]);
    client.expire_active_request(&request_id);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DeadlineExpired
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
    assert_eq!(token_client.balance(&buyer), 0);
    assert_eq!(token_client.balance(&contract_id), 500);
}

#[test]
fn test_finalize_unchallenged_requires_no_auth() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 61));
    let review_deadline = client.get_request(&request_id).review_deadline.unwrap();

    set_ledger_timestamp(&env, review_deadline + 1);
    env.mock_auths(&[]);
    client.finalize_unchallenged(&request_id);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::UnchallengedFinalization
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
}

#[test]
fn test_open_deadline_dispute_requires_buyer_auth_under_strict_auth() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let expiry = client.get_request(&request_id).deadline + DISPUTE_RESPONSE_PERIOD_SECONDS;

    set_ledger_timestamp(&env, expiry);
    env.mock_auths(&[]);
    assert!(client
        .try_open_deadline_dispute(&buyer, &request_id)
        .is_err());
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Active
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 200);

    set_strict_auth(
        &env,
        &contract_id,
        &buyer,
        "open_deadline_dispute",
        (&buyer, &request_id).into_val(&env),
    );
    client.open_deadline_dispute(&buyer, &request_id);
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Disputed
    );
    assert_eq!(
        client.get_request(&request_id).response_deadline,
        Some(expiry + DISPUTE_RESPONSE_PERIOD_SECONDS)
    );

    // A fresh request past the boundary is rejected even with exact buyer auth.
    let commitment_id = client.get_request(&request_id).commitment_id;
    set_strict_auth(
        &env,
        &contract_id,
        &buyer,
        "open_request",
        (&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400)).into_val(&env),
    );
    let r2 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    let expiry2 = client.get_request(&r2).deadline + DISPUTE_RESPONSE_PERIOD_SECONDS;
    set_ledger_timestamp(&env, expiry2 + 1);
    set_strict_auth(
        &env,
        &contract_id,
        &buyer,
        "open_deadline_dispute",
        (&buyer, &r2).into_val(&env),
    );
    assert_contract_error(client.try_open_deadline_dispute(&buyer, &r2), 17);
}

// LIFECYCLE TERMINAL, BOUNDARY, ROLE, METADATA AND RESPONSE REGRESSION TESTS

#[allow(clippy::too_many_arguments)]
fn assert_terminal_request_rejects_lifecycle_mutations(
    env: &Env,
    contract_id: &Address,
    client: &OrbitGuardClient<'_>,
    admin: &Address,
    buyer: &Address,
    seller: &Address,
    token_address: &Address,
    request_id: u64,
    expected_closure: RequestClosure,
) {
    // Move beyond every deadline so terminal status is the only blocking reason.
    set_ledger_timestamp(env, env.ledger().timestamp() + 365 * 24 * 60 * 60);

    let request_before = client.get_request(&request_id);
    let closure_before = client.get_request_closure(&request_id);
    let seller_before = client.get_seller(seller);
    let buyer_count_before = client.get_buyer_active_requests(buyer);
    let token_client = token::Client::new(env, token_address);
    let buyer_balance_before = token_client.balance(buyer);
    let seller_balance_before = token_client.balance(seller);
    let contract_balance_before = token_client.balance(contract_id);

    assert_eq!(request_before.status, RequestStatus::Released);
    assert_eq!(closure_before, expected_closure);

    assert!(client
        .try_submit_evidence(seller, &request_id, &test_hash(env, 201))
        .is_err());
    assert!(client.try_accept_delivery(buyer, &request_id).is_err());
    assert!(client.try_challenge_delivery(buyer, &request_id).is_err());
    assert!(client
        .try_open_deadline_dispute(buyer, &request_id)
        .is_err());
    assert!(client
        .try_submit_dispute_response(seller, &request_id, &test_hash(env, 202))
        .is_err());
    assert!(client.try_finalize_unchallenged(&request_id).is_err());
    assert!(client.try_release_request(&request_id).is_err());
    assert!(client.try_expire_active_request(&request_id).is_err());
    assert!(client.try_expire_disputed_request(&request_id).is_err());
    assert!(client.try_resolve_dispute(admin, &request_id, &10).is_err());

    assert_eq!(client.get_request(&request_id), request_before);
    assert_eq!(client.get_request_closure(&request_id), closure_before);
    assert_eq!(client.get_seller(seller), seller_before);
    assert_eq!(client.get_buyer_active_requests(buyer), buyer_count_before);
    assert_eq!(token_client.balance(buyer), buyer_balance_before);
    assert_eq!(token_client.balance(seller), seller_balance_before);
    assert_eq!(token_client.balance(contract_id), contract_balance_before);
}

fn setup_released_request() -> (Env, Address, Address, Address, Address, Address, u64) {
    let (env, contract_id, admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);

    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 203), &200);
    let request_id =
        client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));

    (
        env,
        contract_id,
        admin,
        buyer,
        seller,
        token_address,
        request_id,
    )
}

#[test]
fn test_terminal_buyer_accepted_request_rejects_all_lifecycle_mutations() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_released_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 204));
    client.accept_delivery(&buyer, &request_id);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::BuyerAccepted
    );
    assert_terminal_request_rejects_lifecycle_mutations(
        &env,
        &contract_id,
        &client,
        &admin,
        &buyer,
        &seller,
        &token_address,
        request_id,
        RequestClosure::BuyerAccepted,
    );
}

#[test]
fn test_terminal_unchallenged_finalized_request_rejects_all_lifecycle_mutations() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_released_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 205));
    let review_deadline = client.get_request(&request_id).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline + 1);
    client.finalize_unchallenged(&request_id);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::UnchallengedFinalization
    );
    assert_terminal_request_rejects_lifecycle_mutations(
        &env,
        &contract_id,
        &client,
        &admin,
        &buyer,
        &seller,
        &token_address,
        request_id,
        RequestClosure::UnchallengedFinalization,
    );
}

#[test]
fn test_terminal_mutual_release_request_rejects_all_lifecycle_mutations() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_released_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.release_request(&request_id);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::MutualRelease
    );
    assert_terminal_request_rejects_lifecycle_mutations(
        &env,
        &contract_id,
        &client,
        &admin,
        &buyer,
        &seller,
        &token_address,
        request_id,
        RequestClosure::MutualRelease,
    );
}

#[test]
fn test_terminal_arbitrated_request_rejects_all_lifecycle_mutations() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_released_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 206));
    client.challenge_delivery(&buyer, &request_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline + 1);
    client.resolve_dispute(&admin, &request_id, &25);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::Arbitrated
    );
    assert_terminal_request_rejects_lifecycle_mutations(
        &env,
        &contract_id,
        &client,
        &admin,
        &buyer,
        &seller,
        &token_address,
        request_id,
        RequestClosure::Arbitrated,
    );
}

#[test]
fn test_terminal_deadline_expired_request_rejects_all_lifecycle_mutations() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_released_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let deadline = client.get_request(&request_id).deadline;
    set_ledger_timestamp(&env, deadline + DISPUTE_RESPONSE_PERIOD_SECONDS + 1);
    client.expire_active_request(&request_id);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DeadlineExpired
    );
    assert_terminal_request_rejects_lifecycle_mutations(
        &env,
        &contract_id,
        &client,
        &admin,
        &buyer,
        &seller,
        &token_address,
        request_id,
        RequestClosure::DeadlineExpired,
    );
}

#[test]
fn test_terminal_dispute_timeout_request_rejects_all_lifecycle_mutations() {
    let (env, contract_id, admin, buyer, seller, token_address, request_id) =
        setup_released_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 207));
    client.challenge_delivery(&buyer, &request_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(
        &env,
        response_deadline + DISPUTE_RESOLUTION_GRACE_SECONDS + 1,
    );
    client.expire_disputed_request(&request_id);

    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::DisputeTimeout
    );
    assert_terminal_request_rejects_lifecycle_mutations(
        &env,
        &contract_id,
        &client,
        &admin,
        &buyer,
        &seller,
        &token_address,
        request_id,
        RequestClosure::DisputeTimeout,
    );
}

#[test]
fn test_open_request_rejects_deadline_equal_to_current_time() {
    let (env, contract_id, _admin, seller, _token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 208), &100);
    let now = 10_000;
    set_ledger_timestamp(&env, now);

    assert_contract_error(client.try_open_request(&buyer, &commitment_id, &now), 14);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
}

#[test]
fn test_open_request_rejects_deadline_before_current_time() {
    let (env, contract_id, _admin, seller, _token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 209), &100);
    let now = 10_000;
    set_ledger_timestamp(&env, now);

    assert_contract_error(
        client.try_open_request(&buyer, &commitment_id, &(now - 1)),
        14,
    );
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
}

#[test]
fn test_open_request_accepts_exact_thirty_day_maximum_deadline() {
    let (env, contract_id, _admin, seller, _token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &500);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 210), &100);
    let now = env.ledger().timestamp();
    let deadline = now + MAX_REQUEST_DURATION_SECONDS;

    let request_id = client.open_request(&buyer, &commitment_id, &deadline);
    let request = client.get_request(&request_id);
    assert_eq!(request.deadline, deadline);
    assert_eq!(request.created_at, now);
    assert_eq!(request.status, RequestStatus::Active);
    assert_eq!(request.reserved_bond, 100);
    assert_eq!(client.get_seller(&seller).locked_bond, 100);
    assert_eq!(client.get_buyer_active_requests(&buyer), 1);
}

#[test]
fn test_open_deadline_dispute_rejected_at_exact_original_deadline() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let deadline = client.get_request(&request_id).deadline;
    set_ledger_timestamp(&env, deadline);

    assert_contract_error(client.try_open_deadline_dispute(&buyer, &request_id), 14);
    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Active);
    assert_eq!(request.response_deadline, None);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_accept_delivery_rejected_after_review_deadline() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 211));
    let review_deadline = client.get_request(&request_id).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline + 1);

    assert_contract_error(client.try_accept_delivery(&buyer, &request_id), 20);
    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Submitted);
    assert_eq!(request.evidence_hash, Some(test_hash(&env, 211)));
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_challenge_delivery_rejected_after_review_deadline() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 212));
    let review_deadline = client.get_request(&request_id).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline + 1);

    assert_contract_error(client.try_challenge_delivery(&buyer, &request_id), 20);
    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Submitted);
    assert_eq!(request.response_deadline, None);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_authorized_non_buyer_cannot_open_deadline_dispute() {
    let (env, contract_id, _buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let deadline = client.get_request(&request_id).deadline;
    set_ledger_timestamp(&env, deadline + 1);

    assert_contract_error(client.try_open_deadline_dispute(&seller, &request_id), 19);
    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Active);
    assert_eq!(request.response_deadline, None);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_buyer_cannot_submit_seller_dispute_response() {
    let (env, contract_id, _admin, buyer, seller, _token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();

    assert_contract_error(
        client.try_submit_dispute_response(&buyer, &request_id, &test_hash(&env, 213)),
        13,
    );
    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Disputed);
    assert_eq!(request.seller_response_hash, None);
    assert_eq!(request.response_deadline, Some(response_deadline));
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_seller_cannot_accept_or_challenge_delivery() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    client.submit_evidence(&seller, &request_id, &test_hash(&env, 214));

    assert_contract_error(client.try_accept_delivery(&seller, &request_id), 19);
    assert_contract_error(client.try_challenge_delivery(&seller, &request_id), 19);

    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Submitted);
    assert_eq!(request.response_deadline, None);
    assert_eq!(request.buyer, buyer);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_all_closure_paths_record_expected_metadata_and_resolution_timestamp() {
    let (env, contract_id, admin, seller, token_address) = setup();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let buyer = Address::generate(&env);
    client.register_seller(&seller);
    client.deposit_bond(&seller, &1_000);
    let commitment_id = client.create_commitment(&seller, &test_hash(&env, 215), &100);

    // BuyerAccepted
    let r1 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &r1, &test_hash(&env, 216));
    client.accept_delivery(&buyer, &r1);
    let request = client.get_request(&r1);
    assert_eq!(request.status, RequestStatus::Released);
    assert_eq!(request.resolved_compensation, None);
    assert_eq!(request.resolved_at, None);
    assert_eq!(
        client.get_request_closure(&r1),
        RequestClosure::BuyerAccepted
    );

    // MutualRelease
    let r2 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.release_request(&r2);
    let request = client.get_request(&r2);
    assert_eq!(request.status, RequestStatus::Released);
    assert_eq!(request.resolved_compensation, None);
    assert_eq!(request.resolved_at, None);
    assert_eq!(
        client.get_request_closure(&r2),
        RequestClosure::MutualRelease
    );

    // UnchallengedFinalization
    let r3 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &r3, &test_hash(&env, 217));
    let review_deadline = client.get_request(&r3).review_deadline.unwrap();
    set_ledger_timestamp(&env, review_deadline + 1);
    client.finalize_unchallenged(&r3);
    let request = client.get_request(&r3);
    assert_eq!(request.status, RequestStatus::Released);
    assert_eq!(request.resolved_compensation, None);
    assert_eq!(request.resolved_at, None);
    assert_eq!(
        client.get_request_closure(&r3),
        RequestClosure::UnchallengedFinalization
    );

    // DeadlineExpired
    let r4 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    let deadline4 = client.get_request(&r4).deadline;
    set_ledger_timestamp(&env, deadline4 + DISPUTE_RESPONSE_PERIOD_SECONDS + 1);
    client.expire_active_request(&r4);
    let request = client.get_request(&r4);
    assert_eq!(request.status, RequestStatus::Released);
    assert_eq!(request.resolved_compensation, None);
    assert_eq!(request.resolved_at, None);
    assert_eq!(
        client.get_request_closure(&r4),
        RequestClosure::DeadlineExpired
    );

    // Arbitrated
    let r5 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &r5, &test_hash(&env, 218));
    client.challenge_delivery(&buyer, &r5);
    let response_deadline = client.get_request(&r5).response_deadline.unwrap();
    let resolution_time = response_deadline + 1;
    set_ledger_timestamp(&env, resolution_time);
    client.resolve_dispute(&admin, &r5, &25);
    let request = client.get_request(&r5);
    assert_eq!(request.status, RequestStatus::Released);
    assert_eq!(request.resolved_compensation, Some(25));
    assert_eq!(request.resolved_at, Some(resolution_time));
    assert_eq!(client.get_request_closure(&r5), RequestClosure::Arbitrated);

    // DisputeTimeout
    let r6 = client.open_request(&buyer, &commitment_id, &(env.ledger().timestamp() + 86_400));
    client.submit_evidence(&seller, &r6, &test_hash(&env, 219));
    client.challenge_delivery(&buyer, &r6);
    let response_deadline = client.get_request(&r6).response_deadline.unwrap();
    set_ledger_timestamp(
        &env,
        response_deadline + DISPUTE_RESOLUTION_GRACE_SECONDS + 1,
    );
    client.expire_disputed_request(&r6);
    let request = client.get_request(&r6);
    assert_eq!(request.status, RequestStatus::Released);
    assert_eq!(request.resolved_compensation, None);
    assert_eq!(request.resolved_at, None);
    assert_eq!(
        client.get_request_closure(&r6),
        RequestClosure::DisputeTimeout
    );

    let seller_info = client.get_seller(&seller);
    assert_eq!(seller_info.total_bond, 975);
    assert_eq!(seller_info.locked_bond, 0);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
    let token_client = token::Client::new(&env, &token_address);
    assert_eq!(token_client.balance(&buyer), 25);
    assert_eq!(token_client.balance(&contract_id), 975);
}

#[test]
fn test_submit_dispute_response_preserves_response_deadline_and_disputed_status() {
    let (env, contract_id, _admin, buyer, seller, _token_address, request_id) =
        setup_disputed_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let response_deadline = client.get_request(&request_id).response_deadline.unwrap();
    set_ledger_timestamp(&env, response_deadline - 1);

    let response = test_hash(&env, 220);
    client.submit_dispute_response(&seller, &request_id, &response);

    let request = client.get_request(&request_id);
    assert_eq!(request.status, RequestStatus::Disputed);
    assert_eq!(request.response_deadline, Some(response_deadline));
    assert_eq!(request.seller_response_hash, Some(response));
    assert_eq!(request.buyer, buyer);
    assert_eq!(client.get_seller(&seller).locked_bond, 200);
}

#[test]
fn test_all_four_refresh_functions_require_no_auth() {
    let (env, contract_id, buyer, seller, request_id) = setup_active_request();
    let client = OrbitGuardClient::new(&env, &contract_id);
    let commitment_id = client.get_request(&request_id).commitment_id;
    client.release_request(&request_id);
    age_request_related_ttls_to_threshold(&env);

    env.mock_auths(&[]);
    client.refresh_seller_ttl(&seller);
    client.refresh_commitment_ttl(&commitment_id);
    client.refresh_request_ttl(&request_id);
    client.refresh_closure_ttl(&request_id);

    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Seller(seller.clone()))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Commitment(commitment_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Request(request_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert!(
        persistent_ttl(&env, &contract_id, &DataKey::Closure(request_id))
            >= REQUEST_PERSISTENT_TTL_EXTEND_TO
    );
    assert_eq!(client.get_seller(&seller).total_bond, 500);
    assert_eq!(client.get_seller(&seller).locked_bond, 0);
    assert_eq!(client.get_buyer_active_requests(&buyer), 0);
    assert_eq!(
        client.get_request(&request_id).status,
        RequestStatus::Released
    );
    assert_eq!(
        client.get_request_closure(&request_id),
        RequestClosure::MutualRelease
    );
}
