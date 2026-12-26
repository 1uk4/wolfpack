/** The embedder contract: type only. The ONNX/Ollama implementations live in @wolfpack/kb (librarian/state/embed). */
export type Vector = number[];

export interface Embedder {
  embed(text: string, hash: string): Promise<Vector>;
}
