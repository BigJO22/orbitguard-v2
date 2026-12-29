# OrbitGuard Bonded V2

**Seller-bonded delivery accountability on Stellar Testnet.**

OrbitGuard is a Soroban smart contract and React frontend that let sellers lock
native XLM collateral behind delivery commitments. Buyers open time-bound
requests against those commitments, sellers submit delivery evidence, and the
contract records a bounded path through buyer review, disputes, single-admin
arbitration, and collateral release.

## Demo

**OrbitGuard V2** is seller-bonded delivery accountability on Stellar/Soroban:
sellers lock native XLM collateral behind delivery commitments, buyers open
time-bound requests, and the contract records evidence hashes, deadlines,
challenges, bounded single-admin arbitration, and collateral release. It is
**not** a buyer-payment escrow.

- **Live application:** https://orbitguard-v2.vercel.app/
- **GitHub repository:** https://github.com/BigJO22/orbitguard-v2
- **Demo video (88 seconds, 1080p):** Demo video: the 88-second MP4 is available in the project folder at `orbitguard-demo-video/orbitguard-v2-demo.mp4`. Its SHA-256 fingerprint is recorded on-chain in Request #2. A public video URL has not yet been published. The rendered MP4 (~50 MB) is intentionally not committed to git.
- **Contract explorer:** https://stellar.expert/explorer/testnet/contract/CDQ25ZQ5RNXNYCB4YXH4U7UPPRJKZLTZITHIALQC7B4PE7GYRCCWLGUN
- **GitHub Pages mirror:** https://bigjo22.github.io/orbitguard-v2/

> **Stellar/Soroban Testnet disclaimer:** OrbitGuard V2 is a Testnet prototype
> only. Testnet XLM has no real-world value, no third-party audit has been
> completed, and buyer payments are not escrowed. See
> [Limitations and future improvements](#limitations-and-future-improvements).

> **Deployment status:** A new contract deployment has been verified on Stellar Testnet. The deployed WASM SHA-256 is `b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807`. The public frontend configuration still requires alignment with this deployment.

---

## What OrbitGuard is

### The problem

Buyers and service providers often agree on scope, deadlines, and delivery
evidence across messages and disconnected tools. When delivery is late or
contested, there may be no shared record of the commitment, no clear deadline
for a response, and no consequence for abandoning the work.

### The approach

OrbitGuard is a **seller-bonded delivery accountability protocol**, not a
payment escrow:

- Sellers register on-chain, deposit native XLM collateral into the contract,
  and publish service commitments with a 32-byte terms hash and a fixed bond per
  request.
- When a buyer opens a request against an active commitment, the contract
  **reserves** that seller bond (`locked_bond`) for the request. No token
  transfer happens when a request is opened.
- The seller submits a 32-byte delivery-evidence hash by the request deadline,
  which starts a 5-day buyer review period.
- The buyer can accept the delivery, challenge it, or allow an unchallenged
  request to be finalized after review. If the seller misses the deadline, the
  buyer can open a missed-deadline dispute during the 2-day opening window.
- A disputed request gives the seller a 2-day window to submit one response
  hash. After that window, the single configured administrator can resolve the
  dispute and award `0..=reserved_bond` to the buyer. Any positive award is
  transferred from the seller's bond to the buyer; opening a dispute never moves
  funds by itself.
- If the administrator does not act, permissionless timeout and expiry paths
  release the reserved collateral with zero compensation, preventing indefinite
  bond lock.
- Closing a request always returns its `reserved_bond` to the seller's available
  collateral unless an arbitrated award reduces the seller's total bond.

### Seller collateral creates economic accountability

A seller must register and deposit native XLM collateral before buyers can
reserve bond against its commitments. `open_request` reserves the commitment's
`bond_per_request` from that seller's
available collateral, and locked collateral cannot be withdrawn. If a dispute
reaches arbitration, the administrator can award up to the request's reserved
bond to the buyer. A seller who repeatedly fails to deliver therefore puts
committed XLM collateral at risk and cannot back new requests beyond its
available bond.

This accountability is bounded and conditional: **reserved collateral is not
compensation already paid**, and **slashing is not automatic**. Compensation
moves only through `resolve_dispute`; every other closure pays zero.

### Difference from conventional payment escrow

- OrbitGuard **never collects, holds, or releases the buyer's purchase
  payment**. Buyers and sellers settle payment outside the protocol.
- The only asset held by the contract is the seller's native XLM bond, used to
  back delivery commitments and pay an arbitrated award if one is ordered.
- The contract stores hashes only. It cannot read or validate terms, delivery
  documents, or the truthfulness of evidence.
- The system is **not fully trustless or decentralized**. One configured
  administrator is the sole arbitrator, and this is a Stellar Testnet prototype
  without a third-party security audit.

### Intended users

- **Sellers** who want to make delivery commitments with visible collateral at
  stake.
- **Buyers** who want a shared on-chain record of deadlines, evidence hashes,
  review windows, and dispute outcomes.
- **Hackathon judges, developers, and reviewers** who want a live, inspectable
  Testnet implementation with an open source contract, typed frontend client,
  and test suite.

---

## Feature highlights

- Seller registration, native XLM bond deposits, and withdrawals limited to
  `total_bond - locked_bond`.
- Service commitments with a terms hash, per-request bond, and
  activate/deactivate controls.
- Time-bound protected requests with a 30-day maximum deadline and a 5-active-
  request cap per buyer.
- Delivery evidence hashes and a 5-day buyer review window.
- Delivery challenges, missed-deadline disputes, seller response hashes, and
  single-admin arbitration capped at the request's reserved bond.
- Permissionless finalization, active-request expiry, and disputed-request
  timeout with zero compensation.
- Permissionless TTL refresh functions that only extend storage lifetime.
- Wallet-free public reads and a request explorer backed by live Soroban RPC
  simulations.
- Stellar Testnet wallet connection for write actions through
  `@creit.tech/stellar-wallets-kit` and `@stellar/stellar-sdk`.

---

## How it works

### Seven-stage lifecycle

1. **Seller registration (`register_seller`)**
   The seller authorizes creation of a `Seller` record with zero total and
   locked bond.

2. **Bond deposit (`deposit_bond`)**
   The seller transfers native XLM into the contract, increasing `total_bond`.
   Available collateral is always `total_bond - locked_bond`.

3. **Service commitment (`create_commitment`)**
   The seller publishes a commitment containing a 32-byte `terms_hash` and a
   positive `bond_per_request`. Deactivation prevents new requests without
   changing existing requests.

4. **Protected request (`open_request`)**
   The buyer selects an active commitment and a future deadline at most 30 days
   away. The contract checks the buyer has fewer than 5 active requests, checks
   the seller has enough available bond, reserves `bond_per_request` by
   increasing `locked_bond`, and creates an `Active` request. No tokens move at
   this stage.

5. **Delivery evidence (`submit_evidence`)**
   The request's seller submits a 32-byte `evidence_hash` on or before the
   deadline. The request moves to `Submitted` and `review_deadline` is set to
   `now + 5 days`.

6. **Buyer review or dispute**
   During the 5-day review window, the buyer can:
   - accept delivery (`accept_delivery`) and close as `BuyerAccepted` with zero
     compensation; or
   - challenge delivery (`challenge_delivery`), moving the request to
     `Disputed` with a 2-day seller response deadline.

   If the buyer does neither, anyone can call `finalize_unchallenged` after the
   review deadline, closing as `UnchallengedFinalization` with zero
   compensation.

   If the seller misses the delivery deadline, the buyer can call
   `open_deadline_dispute` only while `deadline < now <= deadline + 2 days`,
   moving the request to `Disputed` with a 2-day seller response deadline. After
   that opening window, anyone can call `expire_active_request`, closing as
   `DeadlineExpired` with zero compensation.

7. **Dispute response, arbitration, or timeout**
   While `now <= response_deadline`, the seller may submit one
   `response_hash` with `submit_dispute_response`.

   After `response_deadline`, the configured administrator may call
   `resolve_dispute(arbitrator, request_id, buyer_compensation)` while the
   request remains `Disputed`. Valid compensation is
   `0 <= buyer_compensation <= reserved_bond`. A positive award transfers that
   amount of the bond token from the contract to the buyer and reduces the
   seller's `total_bond`; the request closes as `Arbitrated` with
   `resolved_compensation` and `resolved_at` recorded. A zero award transfers
   nothing.

   After `response_deadline + 1 day`, anyone may call
   `expire_disputed_request`, closing as `DisputeTimeout` with zero
   compensation. Whichever transaction executes first closes the request; the
   other then fails because the status is no longer `Disputed`.

An `Active` request can also be closed by mutual consent with
`release_request`, which requires both buyer and seller authorization and
records `MutualRelease` with zero compensation.

### Collateral release

All closures go through a single internal `close_request` helper. It:

- unlocks the request's `reserved_bond` from the seller's `locked_bond`;
- reduces `total_bond` only when an arbitrated compensation is greater than
  zero;
- decrements the buyer's active-request counter when present;
- records the terminal `RequestClosure`;
- sets the request status to `Released`; and
- emits the closure event.

`get_request_closure` exposes the closure reason. Getters and state-changing
functions share the same accounting rules, and only `resolve_dispute` can move
compensation to a buyer.

---

## Protocol timing and security rules

The table below describes the **current local contract source**
(`src/lib.rs`), which includes the timing-alignment changes.

| Rule | Current local source |
| --- | --- |
| Request deadline | Buyer-set, strictly after `now`, at most 30 days ahead |
| Evidence submission | Allowed while `now <= deadline` |
| Buyer review period | 5 days from evidence submission; accept or challenge while `now <= review_deadline` |
| Unchallenged finalization | Permissionless after `review_deadline`, zero compensation |
| Deadline-dispute opening window | Allowed only while `deadline < now <= deadline + 2 days` |
| Active request expiry | Permissionless when `now > deadline + 2 days`, zero compensation |
| Seller dispute response period | 2 days from dispute opening; one response hash while `now <= response_deadline` |
| Arbitration window | Configured administrator only, strictly after `response_deadline`, including the 1-day grace period while the request remains `Disputed` |
| Disputed request timeout | Permissionless when `now > response_deadline + 1 day`, zero compensation |
| Maximum buyer active requests | 5 |
| Maximum compensation per dispute | `reserved_bond` (capped at `0..=reserved_bond`) |

> **Important:** The deployed Testnet contract now uses the verified WASM build `b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807`. See the deployment evidence below. Frontend configuration alignment remains outstanding.

### Access control and trust assumptions

- The contract stores one `Admin` address and one `BondToken` address at
  `initialize`; there is no setter to change either afterward.
- The administrator's **only privileged in-contract action** is
  `resolve_dispute`. The administrator cannot withdraw seller collateral,
  freeze or pause the contract, upgrade code, migrate state, change timing
  constants, or add/remove administrators.
- The administrator cannot resolve during the seller response window. After
  that window, resolution remains possible while the request is `Disputed`,
  including during the 1-day arbitration grace period, unless a permissionless
  timeout closes the request first.
- This is a centralized single-admin arbitration model: users rely on the
  administrator to act honestly and promptly. Key compromise, collusion,
  censorship, or non-resolution are trust risks. There is no multi-signature,
  DAO, jury, appeal, or arbitrator-rotation mechanism in the contract.
- Permissionless `finalize_unchallenged`, `expire_active_request`, and
  `expire_disputed_request` close requests with zero compensation so collateral
  cannot stay locked forever if no one else acts.

### Storage TTL

- Persistent and instance entries use a threshold of `10,000` ledgers and
  request extension to `6,000,000` ledgers.
- Soroban applies the extension only when remaining TTL is at or below the
  threshold and clamps it to the network maximum. On Testnet (protocol 30), the
  verified `max_entry_ttl` is `3,110,400` ledgers (roughly 180 days at a
  5-second ledger target), lower than the requested `6,000,000`.
- The permissionless `refresh_seller_ttl`, `refresh_commitment_ttl`,
  `refresh_request_ttl`, and `refresh_closure_ttl` functions extend TTL only.
  They never change balances, commitments, request statuses, or closures.
- **Archived entries cannot be restored by these functions.** Once an entry has
  left live ledger state, a refresh call fails because the entry no longer
  exists; restoration requires an external footprint restore outside the
  contract's exported functions.
- Read-only RPC simulations do not persist TTL extensions performed by getters.

---

## Architecture

### Repository layout

```text
.
├── src/
│   ├── lib.rs                 # Soroban contract (OrbitGuard)
│   └── test.rs                # Rust contract tests (130 tests)
├── frontend/
│   ├── src/
│   │   ├── contract/
│   │   │   ├── config.ts      # Contract ID, RPC URL, passphrase, bond token
│   │   │   ├── client.ts      # Typed Soroban RPC reads and transaction flow
│   │   │   └── useTransaction.ts
│   │   ├── wallet/useWallet.ts # Stellar Wallets Kit integration
│   │   ├── components/        # Protocol console, explorer, docs, security pages
│   │   └── lib/               # Formatting and protocol reference data
│   ├── public/favicon.svg
│   ├── index.html
│   ├── package.json
│   └── vite.config.ts         # Vite base: / (--mode pages: /orbitguard-v2/)
├── .github/workflows/deploy-pages.yml  # GitHub Pages deployment
├── Cargo.toml
└── Cargo.lock
```

### Contract

- Implemented in Rust with `soroban-sdk` 29, compiled to WASM.
- State types: `SellerInfo`, `ServiceCommitment`, `ProtectedRequest`,
  `RequestStatus`, and `RequestClosure`.
- Instance storage: `Admin`, `BondToken`, `NextCommitmentId`, `NextRequestId`.
- Persistent storage: `Seller(Address)`, `Commitment(u64)`, `Request(u64)`,
  `BuyerActiveRequests(Address)`, and `Closure(u64)`.
- Lifecycle events use one indexed `OrbitEvent` shape with topics `action` and
  `actor`, and data `object_id` and `amount`.
- Request-related persistent records share a long TTL target; counters fail
  closed if missing rather than restarting at ID 1.

### Frontend

- React 19 + TypeScript + Vite.
- Vite uses base `/` for normal/Vercel builds and `/orbitguard-v2/` when built
  with `--mode pages` for GitHub Pages.
- Public pages describe the product, lifecycle, contract reference, security
  model, and limitations. The Protocol Explorer and dashboard read contract
  state without a wallet.
- Write actions are limited to contract methods exposed in the protocol console
  and use the connected wallet for authorization.

### Wallet connection and Stellar interaction

- Wallet integration uses `@creit.tech/stellar-wallets-kit` 2.8.0 configured
  for Stellar Testnet with Stellar-native modules. The supported module list is
  defined in `frontend/src/wallet/useWallet.ts` (Varial, xBull, Albedo, Rabet,
  LOBSTR, Hana, Scopuly, GHOSTSIG, and Fordefi), with web/QR bridge handling for
  xBull, Albedo, and GHOSTSIG.
- Read-only calls use Soroban RPC `simulateTransaction` with a sentinel source
  account. They never sign or submit a transaction.
- Write transactions build the contract invocation, prepare it through Soroban
  RPC, request signature from the connected wallet with the Testnet
  `NETWORK_PASSPHRASE`, submit with `sendTransaction`, and poll `getTransaction`
  until the network reports success or failure.
- The frontend never asks for private keys or seed phrases and does not hardcode
  administrator credentials; the deployed arbitrator address is read from
  contract instance storage at runtime.
- Stellar Testnet configuration is in `frontend/src/contract/config.ts`:

  | Setting | Value |
  | --- | --- |
  | Contract ID | `CDQ25ZQ5RNXNYCB4YXH4U7UPPRJKZLTZITHIALQC7B4PE7GYRCCWLGUN` |
  | Network | Stellar Testnet |
  | RPC URL | `https://soroban-testnet.stellar.org` |
  | Network passphrase | `Test SDF Network ; September 2015` |
  | Bond token | Native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |

No frontend environment variables or `.env` files are required or read by the
code. To point a local build at a different deployment, edit
`frontend/src/contract/config.ts`.

---

## How to Run

### Prerequisites

- **Frontend:** Node.js 22 (used by the GitHub Pages workflow) with npm. The
  app uses the locked dependencies in `frontend/package-lock.json`.
- **Contract tests:** a Rust toolchain with Cargo (`rustc`/`cargo` 1.100.1 was
  used locally). Dependencies are locked in `Cargo.lock` and use
  `soroban-sdk` 29.
- **Optional contract WASM build:** Stellar CLI v25.2.0 or newer is required by
  `soroban-sdk` 29.0.1 to build the contract (`stellar contract build`).
- **Wallet writes (optional):** a browser-based Stellar Testnet wallet and a
  funded Testnet account. Read-only pages and the public explorer need no
  wallet. Testnet XLM has no real-world value.

### Install and run the frontend

From the repository root:

```bash
cd frontend
npm ci
npm run dev
```

Open the URL printed by Vite. The dev server uses `base: '/'`; GitHub Pages
builds pass `--mode pages` to set `base: '/orbitguard-v2/'`.

### Build and preview the frontend

From `frontend/`:

```bash
npm run build
npm run preview
```

`npm run build` runs `tsc --noEmit && vite build` and writes the static site to
`frontend/dist/`. The current build succeeds with a Vite chunk-size warning for
the large main bundle.

### Run the contract tests

From the repository root:

```bash
cargo test
```

The Rust suite contains 130 tests. Optional lint/format checks from the
repository root:

```bash
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
```

### Build the contract WASM (optional)

From the repository root with Stellar CLI v25.2.0+ installed:

```bash
stellar contract build
```

The output is `target/wasm32v1-none/release/orbitguard_bonded_v2.wasm`. The
current local source builds to SHA-256
`B4E0DC6F5CF88C132797412CF58615A43F7AEE94E52E35B9C7D38570357AB807`.

---

## Deployment and verification

### Public frontend

- **Primary live application (Vercel):** https://orbitguard-v2.vercel.app/ —
  root-path Vite production build (`npm run build`). Verified reachable with
  the deployed contract ID present in the served JavaScript bundle.
- **GitHub Pages mirror:** https://bigjo22.github.io/orbitguard-v2/
- **GitHub Pages hosting:** GitHub Pages via GitHub Actions
  (`.github/workflows/deploy-pages.yml`), using the uploaded `frontend/dist`
  artifact and `actions/deploy-pages@v4`.
- **Triggers:** pushes to `main` that affect `frontend/**` or the workflow file,
  plus manual `workflow_dispatch`.
- **Workflow permissions:** `contents: read`, `pages: write`,
  `id-token: write`. The workflow uses Node.js 22, runs `npm ci` and
  `npm run build -- --mode pages` in `frontend/`, and uploads `frontend/dist`.
- The GitHub Pages site serves `favicon.svg` and built assets under
  `/orbitguard-v2/`. The built `index.html` references
  `/orbitguard-v2/favicon.svg`, `/orbitguard-v2/assets/...js`, and
  `/orbitguard-v2/assets/...css`.

### Verified Stellar Testnet deployment

| Item | Value |
| --- | --- |
| Deployed contract ID | `CDQ25ZQ5RNXNYCB4YXH4U7UPPRJKZLTZITHIALQC7B4PE7GYRCCWLGUN` |
| Network | Stellar Testnet |
| Soroban RPC | `https://soroban-testnet.stellar.org` |
| Bond token | Native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| Deployed WASM SHA-256 | `b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807` |
| Local source WASM SHA-256 | `b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807` |

The deployed WASM hash matches the current local contract build. Deployment and initialization transactions, together with subsequent contract interactions, are documented in the Live Stellar Testnet Evidence section below.
### How a reviewer can inspect the contract

1. **Open the live frontend** at https://orbitguard-v2.vercel.app/ (or the
   GitHub Pages mirror at https://bigjo22.github.io/orbitguard-v2/) and use the
   public Protocol Explorer or dashboard to read ABI results without a wallet.
   Request and commitment lookups probe IDs starting at 1 and stop at the first
   missing ID, up to 50.
2. **Inspect the deployed contract on Stellar Expert** at
   https://stellar.expert/explorer/testnet/contract/CDQ25ZQ5RNXNYCB4YXH4U7UPPRJKZLTZITHIALQC7B4PE7GYRCCWLGUN
   to view contract activity and Testnet transactions.
3. **Verify the contract instance over Soroban RPC** by calling
   `getLedgerEntries` for the persistent contract-instance entry
   (`ledger_key_contract_instance`) of the contract ID. The returned instance
   data includes the executable WASM hash and instance storage entries
   (`Admin` and `BondToken`).
4. **Compare the source and configuration** against
   `frontend/src/contract/config.ts`, `frontend/src/lib/protocol.ts`, and
   `src/lib.rs`. Event history is not indexed or fabricated by the frontend;
   inspect contract events and transactions through Testnet tooling.

### Verification status

- `https://orbitguard-v2.vercel.app/`: reachable (HTTP 200); HTML, favicon,
  and built JS/CSS assets load, and the deployed contract ID is present in the
  served JavaScript bundle.
- `cargo test`: 130 tests passed locally.
- `stellar contract build`: succeeds locally and produces the `b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807`
  WASM hash noted above.
- `npm run build`: production build succeeds locally; Vite reports the existing
  large-chunk warning.
- Public frontend URL and built assets were verified reachable, and the live
  JavaScript bundle contains the deployed contract ID.
- No third-party security audit has been performed.
- Live wallet extension flows (connect, disconnect, account switch, and
  transaction signing) have not been end-to-end verified in this environment
  with a supported browser extension; they require a real supported wallet and
  a funded Stellar Testnet account.

---

## Limitations and future improvements

### Current limitations

- **Testnet prototype:** deployed on Stellar Testnet for demonstration and
  testing only. Testnet XLM has no real-world value, and Testnet ledger state
  may reset or become temporarily unavailable.
- **No buyer payment escrow:** the contract never collects, holds, or releases
  the buyer's purchase payment.
- **Single administrator:** one configured address is the sole arbitrator. There
  is no decentralized arbitration, multi-signature control, appeal, or rotation.
- **No automatic slashing:** opening a challenge or deadline dispute does not
  move funds; only `resolve_dispute` can award compensation.
- **Hashes only:** terms, evidence, and dispute responses are 32-byte hashes.
  The contract cannot verify off-chain content or delivery quality.
- **Frontend configuration alignment:** The frontend configuration must be updated to reference the newly verified contract deployment.
- **Storage expiry:** persistent entries can be archived if TTL maintenance is
  neglected. `refresh_*` calls cannot restore already-archived entries; that
  requires an external restore workflow.
- **No V1 to V2 migration:** this is a separate V2 deployment. V1 state is not
  imported, and recovering any V1 position is a separate operation requiring the
  original authorization.
- **Single-asset, single-closure requests:** only the token configured at
  `initialize` (native XLM SAC) is supported. There are no partial deliveries,
  milestones, or multiple bonds per request.
- **No event indexer or historical search:** the frontend reads current contract
  state and does not fabricate event histories.
- **No pause, freeze, upgrade, or state-migration functions:** the contract has
  fixed code and timing constants once deployed.
- **No third-party audit:** local tests and Testnet smoke tests are not a
  substitute for an independent security review.

### Possible future improvements (not implemented)

- Align the frontend configuration with the new verified Testnet contract deployment and verify the public application.
- Complete end-to-end testing of wallet connection and transaction flows with
  real supported browser extensions and funded Testnet accounts.
- Add an event indexer or historical search if current-state RPC reads are not
  sufficient.
- Explore multi-party or decentralized arbitration and appeal mechanisms.
- Consider off-chain evidence/document workflows while keeping on-chain
  commitments verifiable.
- Obtain an independent security audit before any production or mainnet use.

## Live Stellar Testnet Evidence

OrbitGuard V2 has been deployed and exercised on Stellar Testnet. The following references document the deployment and the contract interactions performed against the deployed instance.

### Deployment

- Network: Stellar Testnet
- Contract ID: `CDQ25ZQ5RNXNYCB4YXH4U7UPPRJKZLTZITHIALQC7B4PE7GYRCCWLGUN`
- Contract alias: `orbitguard-v2-final`
- WASM SHA-256: `b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807`

Transactions:
- [Contract deployment](https://stellar.expert/explorer/testnet/tx/53f265c25e942b6151311a546a09b6dd63b731d2c608078bfe1fa692c3cb8c43)
- [Contract initialization](https://stellar.expert/explorer/testnet/tx/2a7c6f4f766a34f8d1d02e24dbd117656d1f1894db77b828d92c7abdb40d7b31)

### Seller registration and collateral

- [Seller registration](https://stellar.expert/explorer/testnet/tx/10daf50ec1c2846d6ff17347642ebceffce919d2baef5823d9f0fe9270b9e407)
- [10 XLM collateral deposit](https://stellar.expert/explorer/testnet/tx/ea84a88e042a26e7fd969130a7f689d987ad3ec66763c02814bd69929dec94a2)
- [Commitment #1 creation](https://stellar.expert/explorer/testnet/tx/2af8ff5f9f0ca234596cfd3088fc58472108b7e0ac4e6ec9fbb0e8abe0d88ce3)

The commitment requires 2 XLM of seller collateral per request.

### Request #1 — Buyer acceptance

Request #1 was opened, evidence was submitted, and the buyer accepted the request.

- [Request opened](https://stellar.expert/explorer/testnet/tx/e89c38a19d3aba5c05ec6aab9f5e172ceed5a291af3b91af18d2823b4ad813da)
- [Evidence submission](https://stellar.expert/explorer/testnet/tx/80fb97b33451410173cb0a5fcc7a485eb8043f302231f80b0cd38dbc26227413)
- [Buyer acceptance](https://stellar.expert/explorer/testnet/tx/0e2f64216aa618e2758613d0d8ab73c2c10d07f1cc154ae682e4dbd0645d8b48)

The final contract getter confirmed:
- Status: `Released`
- Seller total bond: 10 XLM
- Seller locked bond: 0 XLM

Note: The evidence hash used in Request #1 was a test placeholder, not a hash of actual delivery media.

### Request #2 — Demo artifact fingerprint submitted

A second request was opened and the SHA-256 fingerprint of the actual OrbitGuard V2 demo video was submitted as its evidence hash.

- [Request #2 opened](https://stellar.expert/explorer/testnet/tx/992f98e6d226cc38f568d89fb4edc0dcf37739a8f4127c83872fb7f29f76ffc6)
- [Demo video fingerprint submitted](https://stellar.expert/explorer/testnet/tx/1d576fa948423491bcd66c92b2cc9f4514b5101765d73f86ac2f2b97127b9f7a)

Demo video SHA-256:

`482c8dad6ed7ecb71aa64b1b7ff711941d3254da974b3a91ac8579b0e5c85899`

A subsequent read-only `get_request` call confirmed that the exact hash was stored for Request #2.

Current Request #2 state:
- Status: `Submitted`
- Reserved collateral: 2 XLM
- Buyer review is still pending.

The hash establishes a verifiable fingerprint of the demo video file. It does not independently establish that a real-world delivery took place.

### Verification scope and limitations

The deployment and transactions above are on Stellar Testnet. They demonstrate contract interactions and collateral accounting in the tested flows.

OrbitGuard V2 is a prototype. It has not been independently audited, and these Testnet transactions should not be interpreted as a production security certification or evidence of Mainnet readiness.
