/**
 * First line of the domains.yaml hubd generates from pack.yaml. hubd writes it; the CLI refuses to overwrite a file that starts with it.
 * A zod-free leaf so packages that only need the constant (kb, bundled into the harness) don't load the protocol barrel.
 */
export const GENERATED_DOMAINS_HEADER = "# generated from pack.yaml";
