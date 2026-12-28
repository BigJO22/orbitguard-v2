import type {
  LedgerData,
  ProtectedRequest,
  RequestClosure,
  RequestStatus,
  SellerInfo,
} from '../contract/client';
import { BOND_TOKEN_ID, CONTRACT_ID } from '../contract/config';

export const DAY_SECONDS = 86_400n;
export const REVIEW_PERIOD_SECONDS = 5n * DAY_SECONDS;
export const RESPONSE_PERIOD_SECONDS = 2n * DAY_SECONDS;
export const ARBITRATION_GRACE_SECONDS = 1n * DAY_SECONDS;
export const MAX_REQUEST_DURATION_SECONDS = 30n * DAY_SECONDS;
export const MAX_ACTIVE_REQUESTS_PER_BUYER = 5;

export const GITHUB_REPO_URL = 'https://github.com/BigJO22/orbitguard-v2';
export const GITHUB_SOURCE_URL = `${GITHUB_REPO_URL}/blob/main/src/lib.rs`;
export const GITHUB_README_URL = `${GITHUB_REPO_URL}/blob/main/README.md`;
export const STELLAR_TESTNET_CONTRACT_URL = `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`;

export function stellarExpertAccountUrl(address: string): string {
  return `https://stellar.expert/explorer/testnet/account/${address}`;
}

export function stellarExpertTxUrl(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

export interface ProtocolStats {
  /** False until at least one contract read has succeeded. */
  loaded: boolean;
  sellerRecords: SellerInfo[];
  observedSellers: number | null;
  totalCollateral: bigint | null;
  lockedCollateral: bigint | null;
  availableCollateral: bigint | null;
  totalCommitments: number | null;
  activeCommitments: number | null;
  inactiveCommitments: number | null;
  totalRequests: number | null;
  activeRequests: number | null;
  submittedRequests: number | null;
  disputedRequests: number | null;
  resolvedRequests: number | null;
  /** Requests that are not Released — the set whose bonds can still be locked. */
  inFlightRequests: number | null;
}

/**
 * Derives aggregate statistics only from data actually returned by contract reads.
 * Nothing is hardcoded, estimated, or randomly generated. A null value means the
 * statistic is not available (e.g. the contract read has not succeeded yet).
 *
 * Limitations of the contract interface:
 * - There is no global seller list/count. Sellers are observed through the seller
 *   field of each enumerated commitment, plus the connected wallet's get_seller read.
 * - There is no global request/commitment count. The client probes IDs starting at 1
 *   and stops at the first missing ID (bounded by `list*` max).
 */
export function deriveProtocolStats(data: LedgerData): ProtocolStats {
  const loaded = data.lastUpdated !== null;
  if (!loaded) {
    return {
      loaded: false,
      sellerRecords: [],
      observedSellers: null,
      totalCollateral: null,
      lockedCollateral: null,
      availableCollateral: null,
      totalCommitments: null,
      activeCommitments: null,
      inactiveCommitments: null,
      totalRequests: null,
      activeRequests: null,
      submittedRequests: null,
      disputedRequests: null,
      resolvedRequests: null,
      inFlightRequests: null,
    };
  }

  const sellerRecords = Object.values(data.sellers);
  const totalCollateral = sellerRecords.reduce((sum, seller) => sum + seller.total_bond, 0n);
  const lockedCollateral = sellerRecords.reduce((sum, seller) => sum + seller.locked_bond, 0n);
  const activeCommitments = data.commitments.filter((c) => c.active).length;
  const countStatus = (status: RequestStatus) =>
    data.requests.filter((request) => request.status === status).length;

  return {
    loaded: true,
    sellerRecords,
    observedSellers: sellerRecords.length,
    totalCollateral,
    lockedCollateral,
    availableCollateral: totalCollateral - lockedCollateral,
    totalCommitments: data.commitments.length,
    activeCommitments,
    inactiveCommitments: data.commitments.length - activeCommitments,
    totalRequests: data.requests.length,
    activeRequests: countStatus('Active'),
    submittedRequests: countStatus('Submitted'),
    disputedRequests: countStatus('Disputed'),
    resolvedRequests: countStatus('Released'),
    inFlightRequests: data.requests.filter((request) => request.status !== 'Released').length,
  };
}

export function reservingRequestsForSeller(
  requests: ProtectedRequest[],
  sellerAddress: string,
): number {
  return requests.filter(
    (request) => request.seller === sellerAddress && request.status !== 'Released',
  ).length;
}

export const REQUEST_STATUS_GUIDE: Record<
  RequestStatus,
  { label: string; description: string }
> = {
  Active: {
    label: 'Active',
    description:
      'The request is open and the seller’s bond_per_request collateral is reserved. The seller may submit evidence until the delivery deadline.',
  },
  Submitted: {
    label: 'Submitted',
    description:
      'Evidence has been submitted. The buyer has a 5-day review period to accept delivery or open a challenge.',
  },
  Disputed: {
    label: 'Disputed',
    description:
      'A challenge or missed-deadline dispute is open. The seller has a 2-day response window through response_deadline, after which the administrator arbitrator may resolve it; a further 1-day grace period precedes permissionless timeout.',
  },
  Released: {
    label: 'Released',
    description:
      'The request is closed. Its reserved collateral has been released according to the closure path; the closure record records why.',
  },
};

export const CLOSURE_GUIDE: Record<
  RequestClosure,
  { label: string; trigger: string; compensation: string; functionName: string }
> = {
  BuyerAccepted: {
    label: 'BuyerAccepted',
    trigger: 'Buyer accepts submitted evidence during the 5-day review period.',
    compensation: '0 XLM — no token transfer; seller bond is unlocked.',
    functionName: 'accept_delivery',
  },
  UnchallengedFinalization: {
    label: 'UnchallengedFinalization',
    trigger: 'Anyone closes a submitted request after the 5-day review period ends without a buyer challenge.',
    compensation: '0 XLM — seller bond is unlocked.',
    functionName: 'finalize_unchallenged',
  },
  MutualRelease: {
    label: 'MutualRelease',
    trigger: 'Buyer and seller both authorize release of an Active request.',
    compensation: '0 XLM — seller bond is unlocked.',
    functionName: 'release_request',
  },
  Arbitrated: {
    label: 'Arbitrated',
    trigger: 'The configured administrator resolves a Disputed request after the 2-day seller response window ends.',
    compensation: '0 to reserved_bond XLM, as determined by the administrator; transferred from the contract to the buyer when greater than zero.',
    functionName: 'resolve_dispute',
  },
  DeadlineExpired: {
    label: 'DeadlineExpired',
    trigger: 'Anyone expires an Active request after deadline + 2 days.',
    compensation: '0 XLM — seller bond is unlocked.',
    functionName: 'expire_active_request',
  },
  DisputeTimeout: {
    label: 'DisputeTimeout',
    trigger: 'Anyone expires a Disputed request after response_deadline + 1 day.',
    compensation: '0 XLM — seller bond is unlocked.',
    functionName: 'expire_disputed_request',
  },
};

export function describeClosure(closure: RequestClosure | null): string {
  if (!closure) return 'No closure recorded';
  return CLOSURE_GUIDE[closure]?.label ?? closure;
}

export interface FunctionDoc {
  name: string;
  signature: string;
  auth: string;
  category: 'Initialization' | 'Seller bond' | 'Commitments' | 'Requests & delivery' | 'Disputes & expiry' | 'Reads' | 'TTL maintenance';
  summary: string;
}

export const CONTRACT_FUNCTIONS: FunctionDoc[] = [
  {
    name: 'initialize',
    signature: 'initialize(admin, bond_token)',
    auth: 'admin',
    category: 'Initialization',
    summary: 'One-time setup. Stores Admin and BondToken and initializes NextCommitmentId and NextRequestId to 1.',
  },
  {
    name: 'register_seller',
    signature: 'register_seller(seller)',
    auth: 'seller',
    category: 'Seller bond',
    summary: 'Creates SellerInfo with zero total and locked bonds and the current ledger timestamp.',
  },
  {
    name: 'deposit_bond',
    signature: 'deposit_bond(seller, amount)',
    auth: 'seller',
    category: 'Seller bond',
    summary: 'Transfers amount of the bond token from the seller to the contract and increases total_bond.',
  },
  {
    name: 'withdraw_bond',
    signature: 'withdraw_bond(seller, amount)',
    auth: 'seller',
    category: 'Seller bond',
    summary: 'Transfers amount out only when amount <= total_bond − locked_bond, then reduces total_bond.',
  },
  {
    name: 'get_seller',
    signature: 'get_seller(seller) -> SellerInfo',
    auth: 'none',
    category: 'Reads',
    summary: 'Reads total_bond, locked_bond and registered_at. Errors #4 if the seller is not registered.',
  },
  {
    name: 'create_commitment',
    signature: 'create_commitment(seller, terms_hash, bond_per_request) -> u64',
    auth: 'seller',
    category: 'Commitments',
    summary: 'Stores a new active ServiceCommitment for a registered seller and returns its ID.',
  },
  {
    name: 'deactivate_commitment',
    signature: 'deactivate_commitment(commitment_id)',
    auth: 'commitment seller',
    category: 'Commitments',
    summary: 'Sets the commitment active flag to false. Existing requests are unaffected.',
  },
  {
    name: 'activate_commitment',
    signature: 'activate_commitment(commitment_id)',
    auth: 'commitment seller',
    category: 'Commitments',
    summary: 'Sets the commitment active flag to true so buyers can open new requests.',
  },
  {
    name: 'get_commitment',
    signature: 'get_commitment(commitment_id) -> ServiceCommitment',
    auth: 'none',
    category: 'Reads',
    summary: 'Reads a commitment. Errors #9 if it does not exist.',
  },
  {
    name: 'open_request',
    signature: 'open_request(buyer, commitment_id, deadline) -> u64',
    auth: 'buyer',
    category: 'Requests & delivery',
    summary: 'Reserves bond_per_request from an active commitment’s seller, creates an Active request, increments the buyer counter, and enforces the 30-day deadline and 5-request caps.',
  },
  {
    name: 'submit_evidence',
    signature: 'submit_evidence(seller, request_id, evidence_hash)',
    auth: 'request seller',
    category: 'Requests & delivery',
    summary: 'Stores a 32-byte evidence hash, submitted_at and review_deadline = now + 5 days; changes Active -> Submitted.',
  },
  {
    name: 'accept_delivery',
    signature: 'accept_delivery(buyer, request_id)',
    auth: 'request buyer',
    category: 'Requests & delivery',
    summary: 'During the review period, closes a Submitted request as BuyerAccepted with zero compensation.',
  },
  {
    name: 'challenge_delivery',
    signature: 'challenge_delivery(buyer, request_id)',
    auth: 'request buyer',
    category: 'Disputes & expiry',
    summary: 'During the review period, moves Submitted -> Disputed and sets response_deadline = now + 2 days.',
  },
  {
    name: 'finalize_unchallenged',
    signature: 'finalize_unchallenged(request_id)',
    auth: 'permissionless',
    category: 'Requests & delivery',
    summary: 'After the 5-day review period ends with no challenge, closes as UnchallengedFinalization with zero compensation.',
  },
  {
    name: 'release_request',
    signature: 'release_request(request_id)',
    auth: 'buyer AND seller',
    category: 'Requests & delivery',
    summary: 'Mutual release of an Active request. Requires both parties’ authorization; closes as MutualRelease with zero compensation.',
  },
  {
    name: 'get_request',
    signature: 'get_request(request_id) -> ProtectedRequest',
    auth: 'none',
    category: 'Reads',
    summary: 'Reads all ProtectedRequest fields. Errors #10 if the request does not exist.',
  },
  {
    name: 'get_buyer_active_requests',
    signature: 'get_buyer_active_requests(buyer) -> u32',
    auth: 'none',
    category: 'Reads',
    summary: 'Returns the buyer’s active request counter (0 when absent).',
  },
  {
    name: 'open_deadline_dispute',
    signature: 'open_deadline_dispute(buyer, request_id)',
    auth: 'request buyer',
    category: 'Disputes & expiry',
    summary: 'For an Active request, allowed only while deadline < now <= deadline + 2 days. Moves to Disputed and sets response_deadline = now + 2 days.',
  },
  {
    name: 'submit_dispute_response',
    signature: 'submit_dispute_response(seller, request_id, response_hash)',
    auth: 'request seller',
    category: 'Disputes & expiry',
    summary: 'Stores one seller response hash during the 2-day response window through response_deadline. Does not change status or response_deadline.',
  },
  {
    name: 'resolve_dispute',
    signature: 'resolve_dispute(arbitrator, request_id, buyer_compensation)',
    auth: 'configured admin',
    category: 'Disputes & expiry',
    summary: 'After response_deadline (including during the 1-day arbitration grace period and while the request remains Disputed), awards 0..=reserved_bond to the buyer, transfers compensation if > 0, records resolved fields, and closes as Arbitrated.',
  },
  {
    name: 'expire_active_request',
    signature: 'expire_active_request(request_id)',
    auth: 'permissionless',
    category: 'Disputes & expiry',
    summary: 'When Active and now > deadline + 2 days, closes as DeadlineExpired with zero compensation.',
  },
  {
    name: 'expire_disputed_request',
    signature: 'expire_disputed_request(request_id)',
    auth: 'permissionless',
    category: 'Disputes & expiry',
    summary: 'When Disputed and now > response_deadline + 1 day, closes as DisputeTimeout with zero compensation.',
  },
  {
    name: 'get_request_closure',
    signature: 'get_request_closure(request_id) -> RequestClosure',
    auth: 'none',
    category: 'Reads',
    summary: 'Reads the terminal closure record. Errors #29 when no closure exists.',
  },
  {
    name: 'refresh_seller_ttl',
    signature: 'refresh_seller_ttl(seller)',
    auth: 'permissionless',
    category: 'TTL maintenance',
    summary: 'Extends Seller(seller) TTL only. Does not modify balances or other state.',
  },
  {
    name: 'refresh_commitment_ttl',
    signature: 'refresh_commitment_ttl(commitment_id)',
    auth: 'permissionless',
    category: 'TTL maintenance',
    summary: 'Extends Commitment(commitment_id) TTL only.',
  },
  {
    name: 'refresh_request_ttl',
    signature: 'refresh_request_ttl(request_id)',
    auth: 'permissionless',
    category: 'TTL maintenance',
    summary: 'Extends request-related entries (request, seller, buyer counter) and Closure if present.',
  },
  {
    name: 'refresh_closure_ttl',
    signature: 'refresh_closure_ttl(request_id)',
    auth: 'permissionless',
    category: 'TTL maintenance',
    summary: 'Extends Closure(request_id) and request-related entries if present.',
  },
];

export const STORAGE_ENTRIES = [
  { key: 'Admin', durability: 'Instance', value: 'Address — configured arbitrator' },
  { key: 'BondToken', durability: 'Instance', value: 'Address — bond token contract (native XLM SAC)' },
  { key: 'NextCommitmentId', durability: 'Instance', value: 'u64 — starts at 1' },
  { key: 'NextRequestId', durability: 'Instance', value: 'u64 — starts at 1' },
  { key: 'Seller(Address)', durability: 'Persistent', value: 'SellerInfo { total_bond, locked_bond, registered_at }' },
  { key: 'Commitment(u64)', durability: 'Persistent', value: 'ServiceCommitment { id, seller, terms_hash, bond_per_request, created_at, active }' },
  {
    key: 'Request(u64)',
    durability: 'Persistent',
    value:
      'ProtectedRequest { id, commitment_id, buyer, seller, reserved_bond, status, created_at, deadline, evidence_hash, submitted_at, review_deadline, response_deadline, seller_response_hash, resolved_compensation, resolved_at }',
  },
  { key: 'BuyerActiveRequests(Address)', durability: 'Persistent', value: 'u32 — active request counter used for the 5-request cap' },
  { key: 'Closure(u64)', durability: 'Persistent', value: 'RequestClosure { BuyerAccepted, UnchallengedFinalization, MutualRelease, Arbitrated, DeadlineExpired, DisputeTimeout }' },
];

export const EVENT_DOCS = [
  { action: 'seller_register', actor: 'seller', object: '0', amount: '0' },
  { action: 'bond_deposit', actor: 'seller', object: '0', amount: 'deposited amount' },
  { action: 'bond_withdraw', actor: 'seller', object: '0', amount: 'withdrawn amount' },
  { action: 'commit_create', actor: 'seller', object: 'commitment ID', amount: 'bond_per_request' },
  { action: 'commit_deactivate', actor: 'seller', object: 'commitment ID', amount: '0' },
  { action: 'commit_activate', actor: 'seller', object: 'commitment ID', amount: '0' },
  { action: 'request_open', actor: 'buyer', object: 'request ID', amount: 'reserved_bond' },
  { action: 'evidence_submit', actor: 'seller', object: 'request ID', amount: 'reserved_bond' },
  { action: 'dispute_open', actor: 'buyer', object: 'request ID', amount: 'reserved_bond' },
  { action: 'deadline_dispute_open', actor: 'buyer', object: 'request ID', amount: 'reserved_bond' },
  { action: 'dispute_response', actor: 'seller', object: 'request ID', amount: '0' },
  { action: 'delivery_accept', actor: 'buyer', object: 'request ID', amount: '0 (compensation)' },
  { action: 'request_release', actor: 'buyer', object: 'request ID', amount: '0 (compensation)' },
  { action: 'request_finalize', actor: 'seller', object: 'request ID', amount: '0 (compensation)' },
  { action: 'dispute_resolve', actor: 'arbitrator', object: 'request ID', amount: 'actual buyer compensation' },
  { action: 'request_expire', actor: 'seller', object: 'request ID', amount: '0 (compensation)' },
  { action: 'dispute_timeout', actor: 'seller', object: 'request ID', amount: '0 (compensation)' },
] as const;

export const ERROR_DOCS: { code: number; name: string; meaning: string }[] = [
  { code: 1, name: 'AlreadyInitialized', meaning: 'initialize was already called.' },
  { code: 2, name: 'NotInitialized', meaning: 'The Admin entry is missing from instance storage because initialize has not been called.' },
  { code: 3, name: 'AlreadyRegistered', meaning: 'register_seller called for an existing seller.' },
  { code: 4, name: 'NotRegistered', meaning: 'Seller record is missing for a bond/commitment operation.' },
  { code: 5, name: 'InvalidAmount', meaning: 'Deposit, withdrawal or bond_per_request is not greater than zero.' },
  { code: 6, name: 'InsufficientAvailableBond', meaning: 'Operation exceeds total_bond − locked_bond.' },
  { code: 7, name: 'InsufficientLockedBond', meaning: 'close_request found reserved_bond greater than locked_bond.' },
  { code: 8, name: 'ArithmeticError', meaning: 'Checked i128/u64 arithmetic overflowed.' },
  { code: 9, name: 'CommitmentNotFound', meaning: 'Commitment ID does not exist.' },
  { code: 10, name: 'RequestNotFound', meaning: 'Request ID does not exist.' },
  { code: 11, name: 'RequestNotActive', meaning: 'Operation requires Active status.' },
  { code: 12, name: 'CommitmentInactive', meaning: 'open_request called on a deactivated commitment.' },
  { code: 13, name: 'UnauthorizedCommitment', meaning: 'Seller argument does not match the stored seller.' },
  { code: 14, name: 'InvalidDeadline', meaning: 'Deadline invalid for the current request state (e.g. open_request deadline not in the future, deadline dispute opened at or before the deadline, or expiry attempted too early).' },
  { code: 15, name: 'EvidenceAlreadySubmitted', meaning: 'Evidence submission attempted when status is not Active.' },
  { code: 16, name: 'EvidenceNotSubmitted', meaning: 'Accept/challenge/finalize attempted without submitted evidence.' },
  { code: 17, name: 'SubmissionDeadlinePassed', meaning: 'Evidence submitted after deadline, or deadline dispute opened after deadline + 2 days.' },
  { code: 18, name: 'ReviewPeriodActive', meaning: 'finalize_unchallenged called at or before review_deadline.' },
  { code: 19, name: 'UnauthorizedBuyer', meaning: 'Buyer argument does not match request.buyer.' },
  { code: 20, name: 'ReviewPeriodExpired', meaning: 'Accept/challenge attempted after review_deadline.' },
  { code: 21, name: 'UnauthorizedArbitrator', meaning: 'resolve_dispute caller is not the configured Admin.' },
  { code: 22, name: 'DisputeNotActive', meaning: 'Operation requires Disputed status or an existing response_deadline.' },
  { code: 23, name: 'DisputeResponseWindowActive', meaning: 'resolve_dispute called at or before response_deadline.' },
  { code: 24, name: 'ResponseAlreadySubmitted', meaning: 'A second dispute response was submitted.' },
  { code: 25, name: 'InvalidCompensation', meaning: 'Compensation is negative or exceeds reserved_bond.' },
  { code: 26, name: 'DeadlineTooFar', meaning: 'open_request deadline is more than 30 days ahead.' },
  { code: 27, name: 'BuyerRequestLimit', meaning: 'Buyer already has 5 active requests.' },
  { code: 28, name: 'CounterOverflow', meaning: 'BuyerActiveRequests counter overflowed.' },
  { code: 29, name: 'InvalidClosure', meaning: 'Closure missing, or close attempted on an already Released request.' },
  { code: 30, name: 'DisputeResponseWindowExpired', meaning: 'submit_dispute_response called after response_deadline.' },
  { code: 31, name: 'DisputeArbitrationGraceActive', meaning: 'expire_disputed_request called at or before response_deadline + 1 day.' },
];

export const CONTRACT_FACTS = {
  contractId: CONTRACT_ID,
  bondTokenId: BOND_TOKEN_ID,
  network: 'Stellar Testnet',
  name: 'OrbitGuard V2',
};

export function shortHash(hash: string | null, head = 10, tail = 6): string {
  if (!hash) return '—';
  if (hash.length <= head + tail + 1) return hash;
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}
