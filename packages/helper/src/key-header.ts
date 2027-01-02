export const keyPrefix = (header: string): string => (header.toLowerCase() === "authorization" ? "Bearer " : "");
