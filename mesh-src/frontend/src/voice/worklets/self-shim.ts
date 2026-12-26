// Vite 会把 worker 产物里的 import.meta.url 改写成 self.location.href，而 Chromium 在
// AudioWorklet 模块作用域里没有定义 self。这个垫片在 RNNoise 胶水代码之前导入，没有它模块会在
// registerProcessor 之前抛错，addModule 也不会报错，采集节点于是永远建不出来。
if (typeof self === 'undefined') {
  ;(globalThis as unknown as { self: unknown }).self = globalThis
}
