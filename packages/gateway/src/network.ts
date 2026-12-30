import { lookup } from "node:dns/promises";

export interface Address {
  address: string;
  family: number;
}

export interface Network {
  resolve(hostname: string): Promise<Address[]>;
  dial(address: string): string;
}

export const systemNetwork: Network = {
  resolve: (hostname) => lookup(hostname, { all: true }),
  dial: (address) => address,
};
