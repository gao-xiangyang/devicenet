# Raw binary file transfer

After `npm ci` and `npm run build` in the repository root:

```bash
node examples/file-transfer/index.mjs
```

Creates a 1 MiB temporary fixture and transfers it between two local, explicitly paired runtimes via the raw Channel API. The receiver writes to an application-selected temporary path, verifies the expected size and returns a bounded reverse-direction acknowledgement. The sender verifies byte counts, both SHA-256 values and the persisted file. No whole-file Base64 or JSON encoding is used for the transfer.

For simplicity this example fixes the expected size and destination path in the local test harness; a real file protocol must negotiate validated metadata, limits and safe filenames. The example is source-complete, but must be executed with the network dependencies installed before it is advertised as verified.
