// Cross-page pair (combined sign-off) API. The implementation lives with the
// proof shelf in ./proofs.js so the registry and the combination flow share
// one module; this entry keeps the pair workflow importable on its own.
export * from "./proofs.js";
