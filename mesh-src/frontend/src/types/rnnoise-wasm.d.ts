/** `@jitsi/rnnoise-wasm` 没有自带类型声明：它同步构造一个 Emscripten 模块，胶水代码在 worklet 里用。 */
declare module '@jitsi/rnnoise-wasm' {
  export function createRNNWasmModuleSync(): unknown
}
