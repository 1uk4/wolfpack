/** The words the hub uses to refuse a login that is not an owner device. They share the general `forbidden` code, so the console tells them apart by these texts. */
export const scopeRefusal = (kind: string): string => `a ${kind}-scoped token cannot do this`;
export const OWNER_DEVICE_ONLY = "only an owner device can do this";
export const OWNER_DEVICE_PACK_ONLY = "only an owner device can change the pack";

const NOT_OWNER: ReadonlySet<string> = new Set([scopeRefusal("device"), OWNER_DEVICE_ONLY, OWNER_DEVICE_PACK_ONLY]);
/** True when `message` says that marking this device as the owner's would help. */
export const isNotOwnerRefusal = (message: string): boolean => NOT_OWNER.has(message);
