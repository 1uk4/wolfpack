import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { linuxAddresses } from "./own-addresses.js";

export interface Address {
  address: string;
  family: number;
}

export interface Network {
  resolve(hostname: string): Promise<Address[]>;
  dial(address: string): string;
  localAddresses(): string[];
  /** Certificate authority to trust instead of the built-in ones. */
  ca?: string;
}

export const systemNetwork: Network = {
  resolve: (hostname) => lookup(hostname, { all: true }),
  dial: (address) => address,
  localAddresses: () => {
    let found: string[] = [];
    try {
      found = Object.values(networkInterfaces()).flatMap((entries) => (entries ?? []).map((entry) => entry.address));
    } catch {
      found = [];
    }
    return found.length > 0 ? found : linuxAddresses();
  },
};
