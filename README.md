# OrbitGuard Bonded V2 (review build)

This is a separate V2 candidate derived from the uploaded V1 source. It does not modify the deployed V1 contract or its files.

## Security changes in this candidate

- A single `close_request` helper owns collateral unlock, buyer active-request counter decrement, closure metadata, terminal status, and lifecycle event emission.
- `open_deadline_dispute` lets the buyer escalate a missed delivery deadline. It does not transfer or slash collateral. The seller receives the existing dispute-response window, after which the configured arbitrator may resolve the dispute.
- `expire_active_request` is permissionless only after the request deadline plus the two-day deadline-dispute opening window. It releases collateral without compensation; it cannot race the buyer's deadline-dispute window.
- Buyer active requests are capped at five; each request deadline is capped at 30 days.
- Request-related persistent entries are extended to a longer TTL target intended to cover the maximum request, review, and dispute lifecycle.
- Request ID and commitment ID counters fail closed if unexpectedly absent rather than silently restarting at ID 1.
- Missing buyer counters are tolerated during closure and are not reconstructed from a single request's reserved bond.

## Important limitations / review items

- This is a new-contract V2 candidate, not an in-place upgrade for the deployed V1 contract.
- It retains the prototype's single-admin arbitration model and its collateral-only design; it does not escrow the buyer's purchase payment.
- The five-request buyer cap is a fixed protocol constant, not a configurable seller policy.
- The persistent TTL target and all storage-extension behavior must be validated against the exact Soroban protocol/network limits before deployment.
- No migration of V1 state is implemented. Recovering the V1 seller bond is a separate operation and still requires authorization from the original seller address.
- Do not deploy until the full suite is run with the project's pinned Soroban toolchain, code review is complete, and the deployment/admin keys are secured.

## Layout

- `src/lib.rs` — V2 contract source.
- `src/test.rs` — retained V1 regression suite plus V2 security tests.

## Protocol timing

- Buyer review after evidence submission: **5 days**.
- Deadline-dispute opening window after the request deadline: **2 days**.
- Seller response after dispute opening: **2 days**.
- Arbitration grace after the seller response deadline: **1 day**.

The two-day dispute-response constant governs both the deadline-dispute opening window and seller response period. A disputed request can be expired permissionlessly only after the one-day arbitration grace period. The arbitrator may resolve a dispute during that grace period.
