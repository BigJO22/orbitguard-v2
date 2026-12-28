import {
  Account,
  Address,
  Contract,
  nativeToScVal,
  scValToNative,
  TransactionBuilder,
  type Transaction,
  xdr,
} from '@stellar/stellar-sdk';
import { Server } from '@stellar/stellar-sdk/rpc';
import { CONTRACT_ID, NETWORK_PASSPHRASE, RPC_URL } from './config';

// Soroban simulation does not require an existing source account for read-only
// contract calls. This sentinel strkey is only used to construct the envelope;
// no transaction is ever signed or submitted.
const SIMULATION_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

export const server = new Server(RPC_URL, { allowHttp: false });
const contract = new Contract(CONTRACT_ID);

export type RequestStatus = 'Active' | 'Submitted' | 'Disputed' | 'Released';
export type RequestClosure =
  | 'BuyerAccepted'
  | 'UnchallengedFinalization'
  | 'MutualRelease'
  | 'Arbitrated'
  | 'DeadlineExpired'
  | 'DisputeTimeout';

export interface SellerInfo {
  total_bond: bigint;
  locked_bond: bigint;
  registered_at: bigint;
}

export interface ServiceCommitment {
  id: bigint;
  seller: string;
  terms_hash: string;
  bond_per_request: bigint;
  created_at: bigint;
  active: boolean;
}

export interface ProtectedRequest {
  id: bigint;
  commitment_id: bigint;
  buyer: string;
  seller: string;
  reserved_bond: bigint;
  status: RequestStatus;
  created_at: bigint;
  deadline: bigint;
  evidence_hash: string | null;
  submitted_at: bigint | null;
  review_deadline: bigint | null;
  response_deadline: bigint | null;
  seller_response_hash: string | null;
  resolved_compensation: bigint | null;
  resolved_at: bigint | null;
}

/** Exact error codes from src/lib.rs (V2 contract). */
export const CONTRACT_ERRORS: Record<number, string> = {
  1: 'The contract is already initialized.',
  2: 'The contract is not initialized.',
  3: 'This address is already registered as a seller.',
  4: 'Seller is not registered. Call register_seller first.',
  5: 'Amount must be greater than zero.',
  6: 'Insufficient available seller collateral. Deposit more XLM bond or wait for locked requests to close.',
  7: 'Locked bond is insufficient to settle this request.',
  8: 'Arithmetic overflow while updating contract state.',
  9: 'Commitment does not exist.',
  10: 'Request does not exist.',
  11: 'Request is not in Active status.',
  12: 'Commitment is inactive.',
  13: 'Only the commitment seller is authorized for this action.',
  14: 'The deadline is invalid for the current request state.',
  15: 'Evidence has already been submitted.',
  16: 'Evidence has not been submitted.',
  17: 'The submission deadline has passed.',
  18: 'The 7-day buyer review period is still active.',
  19: 'Only the request buyer is authorized for this action.',
  20: 'The 7-day buyer review period has expired.',
  21: 'Only the configured administrator arbitrator can resolve disputes.',
  22: 'Request is not in Disputed status.',
  23: 'The 3-day seller dispute response window is still active; arbitration is not yet allowed.',
  24: 'The seller has already submitted a dispute response.',
  25: 'Compensation must be between 0 and the reserved bond.',
  26: 'The deadline exceeds the 30-day maximum request duration.',
  27: 'Buyer has reached the maximum of 5 active requests.',
  28: 'The active request counter overflowed.',
  29: 'No closure exists for this request.',
  30: 'The 3-day seller dispute response window has expired.',
  31: 'The 3-day arbitration grace period is still active; expiration is not yet allowed.',
};

export class ContractReadError extends Error {
  constructor(
    message: string,
    public readonly code: number | null,
  ) {
    super(message);
    this.name = 'ContractReadError';
  }
}

export class TransactionError extends Error {
  constructor(
    message: string,
    public readonly code: number | null,
  ) {
    super(message);
    this.name = 'TransactionError';
  }
}

export type TxStage = 'preparing' | 'awaiting-signature' | 'submitting' | 'confirming';

export type TxSigner = (
  xdrString: string,
  opts: { networkPassphrase: string; address: string },
) => Promise<{ signedTxXdr: string }>;

function parseContractErrorCode(message: string): number | null {
  const match = /Error\(Contract,\s*#(\d+)\)/.exec(message);
  return match ? Number(match[1]) : null;
}

export function describeContractError(error: unknown, fallback: string): {
  message: string;
  code: number | null;
} {
  const raw =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error ?? '');
  const code = parseContractErrorCode(raw);
  if (code !== null && CONTRACT_ERRORS[code]) {
    return { message: `Contract error #${code}: ${CONTRACT_ERRORS[code]}`, code };
  }
  if (/Account not found/i.test(raw)) {
    return {
      message: 'Your account is not funded on Stellar Testnet. Fund it with Testnet XLM before transacting.',
      code: null,
    };
  }
  if (/insufficient balance|insufficient funds/i.test(raw)) {
    return { message: 'Insufficient XLM balance to cover the amount, fees, and minimum reserve.', code: null };
  }
  if (/timeout|expired|tx_bad_seq/i.test(raw)) {
    return { message: 'The transaction expired or the account sequence changed. Please try again.', code: null };
  }
  return { message: raw.replace(/^HostError:\s*/i, '') || fallback, code };
}

export function describeWalletError(error: unknown): string {
  const raw =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error ?? '');
  if (/reject|denied|declin|cancel|closed the modal/i.test(raw)) {
    return 'Wallet signature was rejected or cancelled. No transaction was submitted.';
  }
  if (/network/i.test(raw)) {
    return `Wallet network error: ${raw}. Switch your wallet to Stellar Testnet.`;
  }
  return raw || 'Your wallet could not sign this transaction.';
}

/** Converts js-xdr BytesN native values (Uint8Array / array-like) to lowercase hex. */
function toHex(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Uint8Array || Array.isArray(value)) {
    return Array.from(value, (b) => Number(b).toString(16).padStart(2, '0')).join('');
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 0 && entries.every(([k]) => /^\d+$/.test(k))) {
      return entries
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, v]) => Number(v).toString(16).padStart(2, '0'))
        .join('');
    }
  }
  return String(value);
}

/** Soroban unit enum variants decode as `["VariantName"]`. */
function toVariant<T extends string>(value: unknown): T {
  if (Array.isArray(value) && value.length === 1 && typeof value[0] === 'object') {
    const keys = Object.keys(value[0] as Record<string, unknown>);
    if (keys.length === 1) return keys[0] as T;
  }
  return String(value) as T;
}

/**
 * Simulates a read-only contract invocation via Soroban RPC. Never signs,
 * submits, or modifies state.
 */
export async function simulateRead(
  method: string,
  ...args: xdr.ScVal[]
): Promise<unknown> {
  const account = new Account(SIMULATION_SOURCE, '0');
  const tx = new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const result = await server.simulateTransaction(tx);
  if ('error' in result && result.error) {
    throw new ContractReadError(result.error, parseContractErrorCode(result.error));
  }
  if (!('result' in result) || !result.result) {
    throw new ContractReadError(`No simulation result for ${method}`, null);
  }
  return scValToNative(result.result.retval);
}

function asContractError(error: unknown, fallback: string): ContractReadError {
  if (error instanceof ContractReadError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ContractReadError(message || fallback, parseContractErrorCode(message));
}

export async function getSeller(address: string): Promise<SellerInfo | null> {
  try {
    return (await simulateRead(
      'get_seller',
      nativeToScVal(Address.fromString(address).toString(), { type: 'address' }),
    )) as SellerInfo;
  } catch (error) {
    const e = asContractError(error, 'Unable to read seller');
    if (e.code === 4) return null; // NotRegistered
    throw e;
  }
}

export async function getCommitment(id: number): Promise<ServiceCommitment | null> {
  try {
    const raw = (await simulateRead(
      'get_commitment',
      nativeToScVal(BigInt(id), { type: 'u64' }),
    )) as Record<string, unknown>;
    return {
      id: raw.id as bigint,
      seller: raw.seller as string,
      terms_hash: toHex(raw.terms_hash) ?? '',
      bond_per_request: raw.bond_per_request as bigint,
      created_at: raw.created_at as bigint,
      active: Boolean(raw.active),
    };
  } catch (error) {
    const e = asContractError(error, 'Unable to read commitment');
    if (e.code === 9) return null; // CommitmentNotFound
    throw e;
  }
}

export async function getRequest(id: number): Promise<ProtectedRequest | null> {
  try {
    const raw = (await simulateRead(
      'get_request',
      nativeToScVal(BigInt(id), { type: 'u64' }),
    )) as Record<string, unknown>;
    return {
      id: raw.id as bigint,
      commitment_id: raw.commitment_id as bigint,
      buyer: raw.buyer as string,
      seller: raw.seller as string,
      reserved_bond: raw.reserved_bond as bigint,
      status: toVariant<RequestStatus>(raw.status),
      created_at: raw.created_at as bigint,
      deadline: raw.deadline as bigint,
      evidence_hash: toHex(raw.evidence_hash),
      submitted_at: raw.submitted_at as bigint | null,
      review_deadline: raw.review_deadline as bigint | null,
      response_deadline: raw.response_deadline as bigint | null,
      seller_response_hash: toHex(raw.seller_response_hash),
      resolved_compensation: raw.resolved_compensation as bigint | null,
      resolved_at: raw.resolved_at as bigint | null,
    };
  } catch (error) {
    const e = asContractError(error, 'Unable to read request');
    if (e.code === 10) return null; // RequestNotFound
    throw e;
  }
}

export async function getRequestClosure(id: number): Promise<RequestClosure | null> {
  try {
    return toVariant<RequestClosure>(
      await simulateRead('get_request_closure', nativeToScVal(BigInt(id), { type: 'u64' })),
    );
  } catch (error) {
    const e = asContractError(error, 'Unable to read closure');
    if (e.code === 29) return null; // InvalidClosure
    throw e;
  }
}

export async function getBuyerActiveRequests(address: string): Promise<number> {
  const value = await simulateRead(
    'get_buyer_active_requests',
    nativeToScVal(Address.fromString(address).toString(), { type: 'address' }),
  );
  return Number(value);
}

export async function getHealth(): Promise<{
  latestLedger: number;
  status: string;
  closeTime: bigint;
}> {
  const health = await server.getHealth();
  const ledger = await server.getLatestLedger();
  return {
    status: health.status,
    latestLedger: ledger.sequence,
    closeTime: BigInt(ledger.closeTime),
  };
}

/** Reads the configured arbitrator from contract instance storage (no hardcoded admin). */
export async function getAdmin(): Promise<string> {
  const instance = await server.getContractInstance(CONTRACT_ID);
  for (const entry of instance.storage ?? []) {
    const key = scValToNative(entry.key);
    if (Array.isArray(key) && key[0] === 'Admin') {
      return String(scValToNative(entry.val));
    }
  }
  throw new ContractReadError('Admin is not present in contract instance storage', 2);
}

/** Native XLM balance in stroops, or null if the account is not yet funded. */
export async function getXlmBalance(address: string): Promise<bigint | null> {
  try {
    const entry = await server.getAccountEntry(address);
    return BigInt(entry.balance);
  } catch {
    return null;
  }
}

type XdrLike =
  | string
  | { toXDR?: (format?: string) => string | Uint8Array }
  | null
  | undefined;

function toBase64(value: XdrLike): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  try {
    if (typeof value.toXDR !== 'function') return null;
    const encoded = value.toXDR('base64');
    return typeof encoded === 'string' ? encoded : Buffer.from(encoded).toString('base64');
  } catch {
    return null;
  }
}

/** Extracts a contract error code from RPC XDR values and diagnostic events. */
function errorCodeFromFailure(failure: {
  resultXdr?: XdrLike;
  resultMetaXdr?: XdrLike;
  diagnosticEventsXdr?: unknown[];
  errorResult?: XdrLike;
}): number | null {
  for (const raw of [
    toBase64(failure.errorResult),
    toBase64(failure.resultXdr),
    toBase64(failure.resultMetaXdr),
  ]) {
    if (!raw) continue;
    const direct = parseContractErrorCode(raw);
    if (direct !== null) return direct;
  }
  try {
    const serialized = JSON.stringify(failure);
    const found = parseContractErrorCode(serialized);
    if (found !== null) return found;
  } catch {
    // Ignore non-serializable XDR objects.
  }
  for (const event of failure.diagnosticEventsXdr ?? []) {
    try {
      const rawEvent =
        typeof event === 'object' && event !== null && 'xdr' in event
          ? String((event as { xdr: unknown }).xdr)
          : typeof event === 'object' && event !== null && 'toXDR' in event
            ? String((event as { toXDR: (f?: string) => unknown }).toXDR('base64'))
            : null;
      const parsed = rawEvent ? xdr.DiagnosticEvent.fromXDR(rawEvent, 'base64') : event;
      const scVal =
        parsed && typeof parsed === 'object' && 'event' in parsed
          ? (parsed as { event: { body: { v0: { data: xdr.ScVal } } } }).event.body.v0.data
          : (parsed as { event?: { body?: { v0?: { data: xdr.ScVal } } } })?.event?.body?.v0?.data;
      if (!scVal) continue;
      const found = parseContractErrorCode(JSON.stringify(scValToNative(scVal)));
      if (found !== null) return found;
    } catch {
      // Ignore undecodable diagnostic events.
    }
  }
  return null;
}

function describeSubmissionError(
  failure: {
    resultXdr?: XdrLike;
    resultMetaXdr?: XdrLike;
    diagnosticEventsXdr?: unknown[];
    errorResult?: XdrLike;
  },
  fallback: string,
): TransactionError {
  const code = errorCodeFromFailure(failure);
  if (code !== null && CONTRACT_ERRORS[code]) {
    return new TransactionError(`Contract error #${code}: ${CONTRACT_ERRORS[code]}`, code);
  }
  const serialized = (() => {
    try {
      return JSON.stringify(failure);
    } catch {
      return '';
    }
  })();
  if (/account not found|insufficient balance|insufficient funds|tx_bad_seq|timeout/i.test(serialized)) {
    const described = describeContractError(serialized, fallback);
    return new TransactionError(described.message, described.code);
  }
  return new TransactionError(fallback, null);
}

/**
 * Builds, simulates/prepares, signs via the connected wallet, submits to Soroban
 * RPC, and polls until the network confirms or rejects the transaction.
 * Returns the transaction hash only after a confirmed SUCCESS.
 */
export async function submitContractTransaction(params: {
  method: string;
  args: xdr.ScVal[];
  source: string;
  sign: TxSigner;
  onStage: (stage: TxStage) => void;
}): Promise<string> {
  const { method, args, source, sign, onStage } = params;

  onStage('preparing');
  let account: Account;
  try {
    account = await server.getAccount(source);
  } catch {
    throw new TransactionError(
      'Your account is not funded on Stellar Testnet. Fund it with Testnet XLM before signing transactions.',
      null,
    );
  }

  const tx = new TransactionBuilder(account, {
    fee: '1000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(90)
    .build();

  let prepared: Transaction;
  try {
    prepared = await server.prepareTransaction(tx);
  } catch (error) {
    const described = describeContractError(error, `Unable to prepare ${method}.`);
    throw new TransactionError(described.message, described.code);
  }

  onStage('awaiting-signature');
  let signedTxXdr: string;
  try {
    ({ signedTxXdr } = await sign(prepared.toXDR(), {
      networkPassphrase: NETWORK_PASSPHRASE,
      address: source,
    }));
  } catch (error) {
    throw new TransactionError(describeWalletError(error), null);
  }

  onStage('submitting');
  let hash: string;
  try {
    const signedTx = TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASE);
    const sent = await server.sendTransaction(signedTx);
    if (sent.status === 'ERROR') {
      throw describeSubmissionError(
        { errorResult: sent.errorResult, diagnosticEventsXdr: sent.diagnosticEvents },
        'Soroban RPC rejected the signed transaction.',
      );
    }
    hash = sent.hash;
  } catch (error) {
    if (error instanceof TransactionError) throw error;
    const described = describeContractError(error, 'Soroban RPC could not accept the transaction.');
    throw new TransactionError(described.message, described.code);
  }

  onStage('confirming');
  const timeoutAt = Date.now() + 90_000;
  while (Date.now() < timeoutAt) {
    try {
      const result = await server.getTransaction(hash);
      if (result.status === 'SUCCESS') return hash;
      if (result.status === 'FAILED') {
        throw describeSubmissionError(
          {
            resultXdr: result.resultXdr,
            resultMetaXdr: result.resultMetaXdr,
            diagnosticEventsXdr: result.diagnosticEventsXdr,
          },
          'The transaction was included in a ledger but failed during execution.',
        );
      }
    } catch (error) {
      if (error instanceof TransactionError) throw error;
      // Transient RPC errors while waiting for confirmation; keep polling.
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  throw new TransactionError(
    `Confirmation timed out. Transaction ${hash} may still confirm on Stellar Testnet; check it on Stellar Expert before retrying.`,
    null,
  );
}

/** IDs are monotonically increasing with no deletion, so probing stops at first miss. */
export async function listCommitments(max = 50): Promise<ServiceCommitment[]> {
  const items: ServiceCommitment[] = [];
  for (let id = 1; id <= max; id++) {
    const item = await getCommitment(id);
    if (!item) break;
    items.push(item);
  }
  return items;
}

export async function listRequests(max = 50): Promise<ProtectedRequest[]> {
  const items: ProtectedRequest[] = [];
  for (let id = 1; id <= max; id++) {
    const item = await getRequest(id);
    if (!item) break;
    items.push(item);
  }
  return items;
}

/** Typed ScVal builders matching the V2 Soroban argument types. */
export const arg = {
  address: (value: string) => nativeToScVal(Address.fromString(value).toString(), { type: 'address' }),
  u64: (value: bigint | number) => nativeToScVal(BigInt(value), { type: 'u64' }),
  i128: (value: bigint | number) => nativeToScVal(BigInt(value), { type: 'i128' }),
  bytes32: (hex: string) => {
    const clean = hex.replace(/^0x/i, '');
    if (!/^[0-9a-f]{64}$/i.test(clean)) {
      throw new Error('Hash must be exactly 32 bytes (64 hexadecimal characters).');
    }
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return nativeToScVal(bytes, { type: 'bytes' });
  },
};

export interface LedgerData {
  health: { status: string; latestLedger: number; closeTime: bigint } | null;
  commitments: ServiceCommitment[];
  requests: ProtectedRequest[];
  closures: Record<number, RequestClosure | null>;
  seller: SellerInfo | null;
  sellers: Record<string, SellerInfo>;
  buyerActive: number | null;
  admin: string | null;
  xlmBalance: bigint | null;
  error: string | null;
  loading: boolean;
  /** Epoch milliseconds of the last successful contract read, or null before any success. */
  lastUpdated: number | null;
}
