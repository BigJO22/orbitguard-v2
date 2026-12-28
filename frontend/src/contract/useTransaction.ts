import { useCallback, useState } from 'react';
import type { xdr } from '@stellar/stellar-sdk';
import { submitContractTransaction, type TxSigner, type TxStage } from './client';

export type TxPhase = 'idle' | TxStage | 'success' | 'error';

export interface TxState {
  phase: TxPhase;
  label: string | null;
  method: string | null;
  hash: string | null;
  error: string | null;
}

const INITIAL: TxState = {
  phase: 'idle',
  label: null,
  method: null,
  hash: null,
  error: null,
};

const ACTIVE_PHASES: TxPhase[] = ['preparing', 'awaiting-signature', 'submitting', 'confirming'];

export function useTransaction(sign: TxSigner, onSuccess: () => void | Promise<void>) {
  const [tx, setTx] = useState<TxState>(INITIAL);

  const run = useCallback(
    async (
      label: string,
      method: string,
      args: xdr.ScVal[],
      address: string,
    ): Promise<void> => {
      setTx({ phase: 'preparing', label, method, hash: null, error: null });
      try {
        const hash = await submitContractTransaction({
          method,
          args,
          source: address,
          sign,
          onStage: (stage: TxStage) => {
            setTx((prev) => ({ ...prev, phase: stage }));
          },
        });
        // The hash is displayed only after Soroban RPC confirms SUCCESS.
        setTx({ phase: 'success', label, method, hash, error: null });
        await onSuccess();
      } catch (error) {
        setTx((prev) => ({
          ...prev,
          phase: 'error',
          error:
            error instanceof Error
              ? error.message
              : 'An unexpected error occurred while preparing or submitting the transaction.',
        }));
      }
    },
    [sign, onSuccess],
  );

  const reset = useCallback(() => setTx(INITIAL), []);

  return {
    tx,
    run,
    reset,
    busy: ACTIVE_PHASES.includes(tx.phase),
  };
}
