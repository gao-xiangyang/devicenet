# Quickstart

In the repository root, run `npm ci`, `npm run build`, then:

```sh
node examples/quickstart/index.mjs
```

The two local runtimes have distinct temporary private keys, explicitly pair each other, and exchange a message in each direction over real loopback TCP. The example uses the public built JavaScript entry points. `device.mjs` is a small example composition helper, not an additional public API.

For two independent processes, see [双设备通信](../../docs/guide/examples/two-devices.md). All public device data is safe to exchange only within your intended trust context; verify the fingerprint independently before trusting a remote device. The example does not authorize every discovered device.

These examples have been added for the public repository. Run them in a supported Node.js environment with the repository dependencies installed before marking the quickstart verified.
