const made = new WeakSet();

export const throwaway = (stack) => (made.add(stack), stack);

export function assertThrowaway(stack) {
  if (!made.has(stack)) throw new Error("conditions run on only the throwaway stack this process made");
}
