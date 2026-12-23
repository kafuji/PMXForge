import type Ammo from "ammojs-typed/wasm";
declare const init: (module: { wasmBinary: ArrayBuffer | Uint8Array }) => Promise<typeof Ammo>;
export default init;
