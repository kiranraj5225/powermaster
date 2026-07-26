// Stub for the heavy runtime imports (react, ./datatable, ./xlsx, generated types) so the
// parser functions in index.ts can be unit-tested in isolation. Any named import resolves to
// a harmless no-op — the parser code under test never touches these at runtime.
module.exports = new Proxy(
  function stub() {},
  {
    get: () => function stub() {},
  },
);
