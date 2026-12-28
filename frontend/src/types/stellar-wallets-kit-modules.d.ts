declare module '@creit.tech/stellar-wallets-kit/modules/utils' {
  import type { ModuleInterface } from '@creit.tech/stellar-wallets-kit/types';

  export function defaultModules(opts?: {
    filterBy: (module: ModuleInterface) => boolean;
  }): ModuleInterface[];

  export function sep43Modules(opts?: {
    filterBy: (module: ModuleInterface) => boolean;
  }): ModuleInterface[];
}
