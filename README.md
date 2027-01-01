# OrbitGuard V2

**Seller-bonded delivery accountability on Stellar.**

OrbitGuard V2 is a Soroban smart contract and React frontend that makes
seller delivery commitments more accountable.

Sellers lock native XLM collateral against service commitments. Buyers
open time-bound requests, and the contract records delivery-evidence
hashes, deadlines, review periods, disputes, arbitration, and collateral
outcomes.

**The key distinction:** OrbitGuard bonds the seller's delivery
commitment. It does not hold or escrow the buyer's purchase payment.

## Try it and review the build

-   **Live application:** https://orbitguard-v2.vercel.app/
-   **Source code:** https://github.com/BigJO22/orbitguard-v2
-   **Deployed Stellar Testnet contract:**
    https://stellar.expert/explorer/testnet/contract/CDQ25ZQ5RNXNYCB4YXH4U7UPPRJKZLTZITHIALQC7B4PE7GYRCCWLGUN
-   **GitHub Pages mirror:** https://bigjo22.github.io/orbitguard-v2/
-   **Demo video:** [Watch the 88-second, 1080p OrbitGuard V2 demo](https://youtu.be/d80Y_-oDb2U). Its SHA-256 fingerprint is recorded on-chain in Request #2.

> **Prototype notice:** OrbitGuard V2 is deployed on Stellar Testnet.
> Testnet XLM has no real-world value. The project has not undergone a
> third-party security audit, and buyer payments are not escrowed.

------------------------------------------------------------------------

## Quick overview

### The problem

Digital service agreements often rely on messages and informal promises.
When delivery is late or disputed, buyers and sellers may lack a shared,
enforceable record of the commitment, deadline, evidence submission, and
resolution process.

### The solution

OrbitGuard adds an on-chain seller-collateral layer to those
commitments:

1.  A seller registers and deposits native XLM collateral.
2.  The seller publishes a service commitment with a fixed bond
    requirement.
3.  A buyer opens a time-bound request, reserving part of the seller's
    available collateral.
4.  The seller submits a delivery-evidence hash before the deadline.
5.  The buyer can accept or challenge the submission. Missed deadlines
    and disputes follow defined on-chain resolution rules.

Collateral is reserved when a request opens; it is not automatically
paid to the buyer. Only the configured administrator can award
compensation through dispute resolution, subject to the request's
reserved-bond limit.

### At a glance

  Item               Details
  ------------------ --------------------------------
  Network            Stellar Testnet
  Smart contract     Soroban, written in Rust
  Frontend           React, TypeScript, and Vite
  Collateral asset   Native XLM
  Soroban SDK        29
  Contract tests     130 passing locally
  Security audit     No third-party audit completed

------------------------------------------------------------------------

## What OrbitGuard is

OrbitGuard is a **seller-bonded delivery accountability protocol**, not
a payment escrow.

### How the protocol works

-   Sellers register on-chain, deposit native XLM collateral, and
    publish service commitments with a 32-byte terms hash and a fixed
    bond per request.
-   When a buyer opens a request against an active commitment, the
    contract reserves the required amount of the seller's available
    collateral in `locked_bond`. No token transfer occurs when a request
    is opened.
-   The seller submits a 32-byte delivery-evidence hash by the request
    deadline. This starts a five-day buyer review period.
-   The buyer can accept the delivery or challenge it. If the buyer
    takes no action during the review period, the request can be
    finalized permissionlessly after the review deadline.
-   If the seller misses the delivery deadline, the buyer can open a
    missed-deadline dispute during the defined two-day opening window.
-   A disputed request gives the seller a two-day response window to
    submit one response hash.
-   After the response window, the configured administrator can resolve
    the dispute and award between zero and the request's reserved bond
    to the buyer.
-   If the administrator does not act, permissionless timeout and expiry
    paths release the reserved collateral with zero compensation.

### Seller collateral creates economic accountability

A seller must register and deposit native XLM collateral before buyers
can reserve bond against the seller's commitments. The `open_request`
function reserves the commitment's `bond_per_request` from the seller's
available collateral. Locked collateral cannot be withdrawn.

If a dispute reaches arbitration, the administrator can award up to the
request's reserved bond to the buyer. A seller who repeatedly fails to
deliver therefore puts committed XLM collateral at risk and cannot back
new requests beyond available collateral.

This accountability is bounded and conditional:

-   Reserved collateral is not compensation already paid.
-   Disputes do not automatically slash collateral.
-   Only `resolve_dispute` can transfer compensation to a buyer.
-   Other closure paths return the reserved collateral without
    compensation.

### Difference from conventional payment escrow

-   OrbitGuard never collects, holds, or releases the buyer's purchase
    payment. Buyers and sellers settle payment outside the protocol.
-   The only asset held by the contract is the seller's native XLM bond.
-   The contract stores hashes only. It cannot read or validate the
    underlying terms, delivery documents, or truthfulness of evidence.
-   The system is not fully trustless or decentralized. One configured
    administrator is the sole arbitrator.

### Intended users

-   **Sellers** who want to make delivery commitments with visible
    collateral at stake.
-   **Buyers** who want a shared on-chain record of deadlines, evidence
    hashes, review windows, and dispute outcomes.
-   **Developers and reviewers** who want to inspect a Stellar Testnet
    implementation, its open-source contract, frontend, and test suite.

------------------------------------------------------------------------

## Feature highlights

-   Seller registration, native XLM bond deposits, and withdrawals
    limited to `total_bond - locked_bond`.
-   Service commitments with a terms hash, per-request bond, and
    activate/deactivate controls.
-   Time-bound protected requests with a 30-day maximum deadline.
-   A maximum of five active requests per buyer.
-   Delivery-evidence hashes and a five-day buyer review window.
-   Delivery challenges, missed-deadline disputes, seller response
    hashes, and single-admin arbitration.
-   Arbitration compensation capped at the request's reserved bond.
-   Permissionless finalization, active-request expiry, and
    disputed-request timeout with zero compensation.
-   Permissionless TTL refresh functions that only extend storage
    lifetime.
-   Wallet-free public reads and a request explorer backed by live
    Soroban RPC simulations.
-   Stellar Testnet wallet connection for write actions through Stellar
    Wallets Kit and the Stellar SDK.

------------------------------------------------------------------------

## Request lifecycle

### 1. Seller registration --- `register_seller`

The seller authorizes creation of a `Seller` record with zero total and
locked bond.

### 2. Bond deposit --- `deposit_bond`

The seller transfers native XLM into the contract, increasing
`total_bond`.

Available collateral is:

`total_bond - locked_bond`

### 3. Service commitment --- `create_commitment`

The seller publishes a commitment containing a 32-byte `terms_hash` and
a positive `bond_per_request`.

Deactivation prevents new requests without changing existing requests.

### 4. Protected request --- `open_request`

The buyer selects an active commitment and a future deadline no more
than 30 days away.

The contract checks that the buyer has fewer than five active requests,
checks that the seller has enough available collateral, reserves
`bond_per_request` by increasing `locked_bond`, and creates an `Active`
request.

No tokens move when a request is opened.

### 5. Delivery evidence --- `submit_evidence`

The seller submits a 32-byte `evidence_hash` on or before the request
deadline.

The request moves to `Submitted`, and `review_deadline` is set to five
days after submission.

### 6. Buyer review or dispute

During the five-day review window, the buyer can:

-   **Accept delivery** with `accept_delivery`, closing as
    `BuyerAccepted` with zero compensation.
-   **Challenge delivery** with `challenge_delivery`, moving the request
    to `Disputed` with a two-day seller response deadline.

If the buyer does neither, anyone can call `finalize_unchallenged` after
the review deadline. This closes the request as
`UnchallengedFinalization` with zero compensation.

If the seller misses the delivery deadline, the buyer can call
`open_deadline_dispute` only while:

`deadline < now <= deadline + 2 days`

This moves the request to `Disputed` with a two-day seller response
deadline.

After that opening window, anyone can call `expire_active_request`,
closing as `DeadlineExpired` with zero compensation.

### 7. Dispute response, arbitration, or timeout

While `now <= response_deadline`, the seller may submit one
`response_hash` using `submit_dispute_response`.

After `response_deadline`, the configured administrator may call:

`resolve_dispute(arbitrator, request_id, buyer_compensation)`

Allowed compensation is:

`0 <= buyer_compensation <= reserved_bond`

A positive award transfers that amount of the bond token from the
contract to the buyer and reduces the seller's `total_bond`. The request
closes as `Arbitrated`, with `resolved_compensation` and `resolved_at`
recorded. A zero award transfers nothing.

After `response_deadline + 1 day`, anyone may call
`expire_disputed_request`, closing as `DisputeTimeout` with zero
compensation.

Whichever transaction executes first closes the request. The other then
fails because the request is no longer `Disputed`.

An `Active` request can also be closed by mutual consent using
`release_request`, which requires both buyer and seller authorization
and records `MutualRelease` with zero compensation.

------------------------------------------------------------------------

## Collateral release and accounting

All closures go through a single internal `close_request` helper. It:

-   Unlocks the request's `reserved_bond` from the seller's
    `locked_bond`.
-   Reduces `total_bond` only when an arbitrated compensation is greater
    than zero.
-   Decrements the buyer's active-request counter when present.
-   Records the terminal `RequestClosure`.
-   Sets the request status to `Released`.
-   Emits the closure event.

`get_request_closure` exposes the closure reason. Only `resolve_dispute`
can move compensation to a buyer. Other closure paths return reserved
collateral without compensation.

------------------------------------------------------------------------

## Protocol timing and security rules

The following rules describe the current local contract source
(`src/lib.rs`).

  ---------------------------------------------------------------------------
  Rule                                Contract behavior
  ----------------------------------- ---------------------------------------
  Request deadline                    Buyer-set, strictly after `now`, at
                                      most 30 days ahead

  Evidence submission                 Allowed while `now <= deadline`

  Buyer review period                 Five days from evidence submission

  Buyer accept/challenge              Allowed while `now <= review_deadline`

  Unchallenged finalization           Permissionless after `review_deadline`,
                                      zero compensation

  Deadline-dispute opening            Allowed only while
                                      `deadline < now <= deadline + 2 days`

  Active request expiry               Permissionless when
                                      `now > deadline + 2 days`, zero
                                      compensation

  Seller dispute response             One response hash while
                                      `now <= response_deadline`

  Arbitration                         Configured administrator only, strictly
                                      after `response_deadline`, while
                                      request remains `Disputed`

  Disputed request timeout            Permissionless when
                                      `now > response_deadline + 1 day`, zero
                                      compensation

  Maximum active requests per buyer   Five

  Maximum compensation                `reserved_bond`
  ---------------------------------------------------------------------------

### Access control and trust assumptions

-   The contract stores one `Admin` address and one `BondToken` address
    at initialization. There is no setter to change either afterward.
-   The administrator's only privileged in-contract action is
    `resolve_dispute`.
-   The administrator cannot withdraw seller collateral, freeze or pause
    the contract, upgrade code, migrate state, change timing constants,
    or add/remove administrators.
-   The administrator cannot resolve during the seller response window.
    After that window, resolution remains possible while the request is
    `Disputed`, including during the one-day arbitration grace period,
    unless a permissionless timeout closes the request first.
-   This is a centralized single-admin arbitration model. Users rely on
    the administrator to act honestly and promptly. Key compromise,
    collusion, censorship, or non-resolution are trust risks.
-   There is no multi-signature, DAO, jury, appeal, or
    arbitrator-rotation mechanism in the contract.
-   Permissionless finalization and expiry functions close eligible
    requests with zero compensation so collateral cannot remain locked
    indefinitely if no one else acts.

### Storage TTL

-   Persistent and instance entries use a threshold of 10,000 ledgers
    and a requested extension to 6,000,000 ledgers.
-   Soroban applies extension only when remaining TTL is at or below the
    threshold and clamps it to the network maximum.
-   On Testnet protocol 30, the verified `max_entry_ttl` is 3,110,400
    ledgers, roughly 180 days at a five-second ledger target, lower than
    the requested 6,000,000.
-   The permissionless `refresh_seller_ttl`, `refresh_commitment_ttl`,
    `refresh_request_ttl`, and `refresh_closure_ttl` functions extend
    TTL only. They do not change balances, commitments, request
    statuses, or closures.
-   Archived entries cannot be restored by these functions. Once an
    entry has left live ledger state, a refresh call fails because the
    entry no longer exists; restoration requires an external
    footprint-restore operation.
-   Read-only RPC simulations do not persist TTL extensions performed by
    getters.

------------------------------------------------------------------------

## Architecture

### Repository layout

``` text
.
├── src/
│   ├── lib.rs                  # Soroban contract
│   └── test.rs                 # Rust contract tests
├── frontend/
│   ├── src/
│   │   ├── contract/
│   │   │   ├── config.ts       # Contract ID, RPC URL, passphrase, bond token
│   │   │   ├── client.ts       # Typed Soroban RPC reads and transaction flow
│   │   │   └── useTransaction.ts
│   │   ├── wallet/
│   │   │   └── useWallet.ts    # Stellar Wallets Kit integration
│   │   ├── components/         # Protocol console, explorer, docs, security pages
│   │   └── lib/                # Formatting and protocol reference data
│   ├── public/favicon.svg
│   ├── index.html
│   └── package.json
├── .github/workflows/deploy-pages.yml
├── Cargo.toml
└── Cargo.lock
```

### Smart contract and frontend

-   The contract is implemented in Rust with `soroban-sdk` 29 and
    compiled to WASM.
-   State types include `SellerInfo`, `ServiceCommitment`,
    `ProtectedRequest`, `RequestStatus`, and `RequestClosure`.
-   Instance storage includes `Admin`, `BondToken`, `NextCommitmentId`,
    and `NextRequestId`.
-   Persistent storage includes seller, commitment, request, buyer
    active-request counter, and closure records.
-   Lifecycle events use an indexed `OrbitEvent` shape with topics
    `action` and `actor`, and data `object_id` and `amount`.
-   The frontend uses React 19, TypeScript, and Vite.
-   Public pages describe the product, lifecycle, contract reference,
    security model, and limitations.
-   The Protocol Explorer and dashboard read contract state without a
    wallet.
-   Write actions use the connected wallet to authorize contract calls.

### Wallet connection and Stellar interaction

-   Wallet integration uses `@creit.tech/stellar-wallets-kit` 2.8.0 with
    Stellar-native modules, preserving the existing desktop/browser
    wallets (including Varial/Freighter, xBull, Albedo, RABET, LOBSTR,
    Hana, Scopuly, GHOSTSIG and Fordefi) alongside direct mobile
    providers and an optional WalletConnect v2 bridge.
-   WalletConnect is configured only through the build-time
    `VITE_WALLETCONNECT_PROJECT_ID` environment variable, is restricted
    to the `stellar:testnet` namespace/chain, and is hidden when the
    Project ID is missing or invalid. Direct wallet connections continue
    to work without it. Compatible mobile wallets depend on each
    wallet's Stellar WalletConnect support; not every mobile wallet
    supports the Stellar namespace.
-   Read-only calls use Soroban RPC `simulateTransaction` with a
    sentinel source account. They do not sign or submit a transaction.
-   Write transactions build the contract invocation, prepare it through
    Soroban RPC, request a signature from the connected wallet, submit
    with `sendTransaction`, and poll `getTransaction` for the network
    result.
-   The frontend does not ask for private keys or seed phrases.
-   The deployed arbitrator address is read from contract instance
    storage at runtime.

### Current frontend network configuration

The frontend configuration is maintained in
`frontend/src/contract/config.ts`.

  ------------------------------------------------------------------------------------------------
  Setting                             Value
  ----------------------------------- ------------------------------------------------------------
  Contract ID                         `CDQ25ZQ5RNXNYCB4YXH4U7UPPRJKZLTZITHIALQC7B4PE7GYRCCWLGUN`

  Network                             Stellar Testnet

  RPC URL                             `https://soroban-testnet.stellar.org`

  Network passphrase                  `Test SDF Network ; September 2015`

  Bond token                          Native XLM SAC
                                      `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
  ------------------------------------------------------------------------------------------------

The frontend reads one optional build-time environment variable:

-   `VITE_WALLETCONNECT_PROJECT_ID`: a 32-character hexadecimal
    WalletConnect/Reown Project ID. When set, the wallet modal offers an
    optional WalletConnect v2 bridge restricted to `stellar:testnet`.
    When unset or invalid, WalletConnect is hidden and direct mobile and
    browser-extension wallets still work. Copy `frontend/.env.example`
    to `frontend/.env.local` for local use; `.env.local` is git-ignored
    and must not be committed. Vite embeds this public identifier into
    the built bundle, so production builds require the variable to be
    configured in the hosting environment before building.

To point a local build at a different deployment, edit
`frontend/src/contract/config.ts`.

------------------------------------------------------------------------

## Run locally

### Prerequisites

-   **Frontend:** Node.js 22 or newer with npm. Dependencies are locked
    in `frontend/package-lock.json`.
-   **Contract tests:** Rust and Cargo. The project uses `soroban-sdk`
    29.
-   **Optional contract WASM build:** Stellar CLI compatible with the
    Soroban SDK 29 toolchain.
-   **Wallet writes (optional):** A browser-based Stellar Testnet wallet
    and a funded Testnet account. Read-only pages and the public
    explorer do not require a wallet.

### Install and run the frontend

From the repository root:

``` bash
cd frontend
npm ci
npm run dev
```

Open the local URL printed by Vite.

### Build and preview the frontend

From `frontend/`:

``` bash
npm run build
npm run preview
```

`npm run build` runs the TypeScript check and Vite production build,
writing the static site to `frontend/dist/`. The current build succeeds
with a Vite chunk-size warning for the large main bundle.

### Run contract tests

From the repository root:

``` bash
cargo test
```

The local Rust test suite contains 130 tests.

Optional formatting and lint checks:

``` bash
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
```

### Build the contract WASM

From the repository root:

``` bash
stellar contract build
```

The output is:

`target/wasm32v1-none/release/orbitguard_bonded_v2.wasm`

The current local source build has SHA-256:

`b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807`

------------------------------------------------------------------------

## Deployment and verification

### Public frontend

-   **Primary application:** https://orbitguard-v2.vercel.app/
-   **GitHub Pages mirror:** https://bigjo22.github.io/orbitguard-v2/
-   The Vercel build uses the root Vite base path. The GitHub Pages
    workflow builds with the `/orbitguard-v2/` base path.
-   The GitHub Pages workflow is defined in
    `.github/workflows/deploy-pages.yml`. It runs on qualifying pushes
    to `main` and can also be started manually, passing the optional
    repository variable `VITE_WALLETCONNECT_PROJECT_ID` into the build.
-   For Vercel, add `VITE_WALLETCONNECT_PROJECT_ID` in Project Settings
    → Environment Variables for Production (and Preview if desired),
    using the 32-character hexadecimal Project ID, then redeploy so Vite
    embeds it at build time. Register the deployed origin(s), including
    `https://orbitguard-v2.vercel.app`, in the WalletConnect/Reown
    project dashboard.

The frontend source configuration points to the deployed contract ID
listed above. Previous deployment checks reported the Vercel application
and built assets reachable, with the deployed contract ID present in the
served JavaScript bundle. Wallet-extension and mobile WalletConnect
connection/pairing/signing flows still require end-to-end testing with
supported wallets and a funded Testnet account.

### Verified Stellar Testnet deployment

  --------------------------------------------------------------------------------------------------------
  Item                                Value
  ----------------------------------- --------------------------------------------------------------------
  Contract ID                         `CDQ25ZQ5RNXNYCB4YXH4U7UPPRJKZLTZITHIALQC7B4PE7GYRCCWLGUN`

  Network                             Stellar Testnet

  Contract alias                      `orbitguard-v2-final`

  Deployed WASM SHA-256               `b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807`

  Local source WASM SHA-256           `b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807`

  Bond token                          Native XLM SAC
                                      `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
  --------------------------------------------------------------------------------------------------------

The deployed WASM hash matches the current local contract build.

### Deployment transactions

-   [Contract
    deployment](https://stellar.expert/explorer/testnet/tx/53f265c25e942b6151311a546a09b6dd63b731d2c608078bfe1fa692c3cb8c43)
-   [Contract
    initialization](https://stellar.expert/explorer/testnet/tx/2a7c6f4f766a34f8d1d02e24dbd117656d1f1894db77b828d92c7abdb40d7b31)

### Seller registration and collateral

-   [Seller
    registration](https://stellar.expert/explorer/testnet/tx/10daf50ec1c2846d6ff17347642ebceffce919d2baef5823d9f0fe9270b9e407)
-   [10 XLM collateral
    deposit](https://stellar.expert/explorer/testnet/tx/ea84a88e042a26e7fd969130a7f689d987ad3ec66763c02814bd69929dec94a2)
-   [Commitment #1
    creation](https://stellar.expert/explorer/testnet/tx/2af8ff5f9f0ca234596cfd3088fc58472108b7e0ac4e6ec9fbb0e8abe0d88ce3)

The commitment requires 2 XLM of seller collateral per request.

### Request #1 --- Buyer acceptance

Request #1 was opened, evidence was submitted, and the buyer accepted
the request.

-   [Request
    opened](https://stellar.expert/explorer/testnet/tx/e89c38a19d3aba5c05ec6aab9f5e172ceed5a291af3b91af18d2823b4ad813da)
-   [Evidence
    submission](https://stellar.expert/explorer/testnet/tx/80fb97b33451410173cb0a5fcc7a485eb8043f302231f80b0cd38dbc26227413)
-   [Buyer
    acceptance](https://stellar.expert/explorer/testnet/tx/0e2f64216aa618e2758613d0d8ab73c2c10d07f1cc154ae682e4dbd0645d8b48)

The final contract getter confirmed:

-   Status: `Released`
-   Seller total bond: 10 XLM
-   Seller locked bond: 0 XLM

**Evidence note:** The evidence hash used in Request #1 was a test
placeholder, not a hash of actual delivery media.

### Request #2 --- Demo artifact fingerprint submitted

A second request was opened and the SHA-256 fingerprint of the actual
OrbitGuard V2 demo video was submitted as its evidence hash.

-   [Request #2
    opened](https://stellar.expert/explorer/testnet/tx/992f98e6d226cc38f568d89fb4edc0dcf37739a8f4127c83872fb7f29f76ffc6)
-   [Demo video fingerprint
    submitted](https://stellar.expert/explorer/testnet/tx/1d576fa948423491bcd66c92b2cc9f4514b5101765d73f86ac2f2b97127b9f7a)

Demo video SHA-256:

`482c8dad6ed7ecb71aa64b1b7ff711941d3254da974b3a91ac8579b0e5c85899`

A read-only `get_request` call confirmed that the exact hash was stored
for Request #2.

Recorded Request #2 state:

-   Status: `Submitted`
-   Reserved collateral: 2 XLM
-   Buyer review: pending at the time of verification

The hash establishes a verifiable fingerprint of the demo video file. It
does not independently establish that a real-world delivery took place.

### Verification scope

The deployment and transactions above are on Stellar Testnet. They
demonstrate contract interactions and collateral accounting in the
tested flows.

-   `cargo test`: 130 tests passed locally.
-   `stellar contract build`: succeeds locally and produces the WASM
    hash listed above.
-   `npm run build`: succeeds locally; Vite reports a large-chunk
    warning.
-   The deployed contract WASM hash matches the current local source
    build.
-   Live wallet extension and mobile WalletConnect flows (connect,
    disconnect, account switch, and transaction signing) have not been
    end-to-end verified in this environment with a supported wallet and
    funded Testnet account. The WalletConnect option initializes and is
    offered in the wallet modal in local preview builds, but real
    pairing, address retrieval and signing with a mobile wallet have not
    been verified and depend on a compatible mobile wallet and working
    WalletConnect Project configuration.
-   No third-party security audit has been performed.

------------------------------------------------------------------------

## Limitations and future improvements

### Current limitations

-   **Testnet prototype:** Deployed on Stellar Testnet for demonstration
    and testing. Testnet XLM has no real-world value, and Testnet ledger
    state may reset or become temporarily unavailable.
-   **No buyer payment escrow:** The contract never collects, holds, or
    releases the buyer's purchase payment.
-   **Single administrator:** One configured address is the sole
    arbitrator. There is no decentralized arbitration, multi-signature
    control, appeal, or rotation.
-   **No automatic slashing:** Opening a challenge or deadline dispute
    does not move funds. Only `resolve_dispute` can award compensation.
-   **Hashes only:** Terms, evidence, and dispute responses are 32-byte
    hashes. The contract cannot verify off-chain content or delivery
    quality.
-   **Storage expiry:** Persistent entries can be archived if TTL
    maintenance is neglected. `refresh_*` calls cannot restore already
    archived entries; that requires an external restore workflow.
-   **No V1-to-V2 migration:** This is a separate V2 deployment. V1
    state is not imported, and recovering any V1 position is a separate
    operation requiring the original authorization.
-   **Single asset and single-closure requests:** Only the token
    configured at initialization (native XLM SAC) is supported. There
    are no partial deliveries, milestones, or multiple bonds per
    request.
-   **No event indexer or historical search:** The frontend reads
    current contract state and does not fabricate event histories.
-   **No pause, freeze, upgrade, or state-migration functions:**
    Contract code and timing constants are fixed once deployed.
-   **No third-party audit:** Local tests and Testnet smoke tests are
    not a substitute for independent security review.

### Possible future improvements

-   Complete end-to-end testing of wallet connection and transaction
    flows with supported browser extensions and funded Testnet accounts.
-   Add an event indexer or historical search if current-state RPC reads
    are not sufficient.
-   Explore multi-party or decentralized arbitration and appeal
    mechanisms.
-   Consider off-chain evidence/document workflows while keeping
    on-chain commitments verifiable.
-   Obtain an independent security audit before any production or
    Mainnet use.

------------------------------------------------------------------------

## Live Stellar Testnet evidence

OrbitGuard V2 has been deployed and exercised on Stellar Testnet. The
transaction references above document deployment and contract
interactions performed against the deployed instance.

For independent inspection, reviewers can:

1.  Open the [live application](https://orbitguard-v2.vercel.app/) and
    use the public Protocol Explorer or dashboard to read contract state
    without connecting a wallet.
2.  Inspect the [deployed contract on Stellar
    Expert](https://stellar.expert/explorer/testnet/contract/CDQ25ZQ5RNXNYCB4YXH4U7UPPRJKZLTZITHIALQC7B4PE7GYRCCWLGUN).
3.  Review the deployment, initialization, seller registration,
    collateral deposit, commitment creation, and request transactions
    linked above.
4.  Compare the deployed WASM hash with the local source build hash and
    inspect `frontend/src/contract/config.ts` for the frontend's
    contract configuration.

OrbitGuard V2 is a Testnet prototype. These transactions demonstrate the
recorded flows; they are not a production security certification or
evidence of Mainnet readiness.
