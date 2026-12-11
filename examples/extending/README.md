# Provider extension examples

- `http-discovery.ts`: serial HTTPS snapshot synchronization, local advertisement upload, cancellation and expiry. Implement the directory API in your own host; discovery grants no authorization.
- `platform-trust.ts`: mandatory authorization policy over a verified, host-supplied snapshot. Do not feed untrusted discovery results into it.
- `transport-adapter.ts`: contract skeleton around an injected secure driver. It is intentionally not a standalone authenticated network implementation.

These TypeScript examples import the public source entry points for type checking inside the repository. Once npm publication is ready, replace imports with the verified package exports. Do not import src/internal in application extensions.

Read the [extension guide](../../docs/guide/extending/index.md) for requirements. Typecheck examples with `npm exec -- tsc --noEmit -p examples/tsconfig.json` after installing the repository's dependencies. HTTP integration and the custom transport driver require the host's services and real acceptance tests.
