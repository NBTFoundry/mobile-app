# Downloaded installer actions

Both Android and iOS keep the Rust installer library for SSH, discovery, activation, bounded
command execution, verified release snapshots and coding parsing. The phone
loads the install/update/tool and coding actions from a signed JavaScript
package published with `NBTFoundry/installer` releases.

Opening the installer prepares the compatible core from the catalog. The app
checks its dedicated RSA-3072 signature, manifest, native interface version,
payload digest and size before evaluating it. The accepted package is stored
atomically in app storage and reverified when loaded. Its sequence is the
rollback floor. A failed download or evaluation keeps the previously accepted
core. Turning betas off never silently downgrades that core.

`src/installer/core/` owns catalog parsing, selection and loading;
`modules/car-install/actions.ts` adapts its actions to the installer screens.
Rust streams release bytes directly from a verified snapshot; JavaScript sees
metadata and progress. Commands return stdout, stderr, status, signal and
truncation, which the actions check. Coding definitions and transitions live
in the downloaded core; native code parses and serializes validated tokens.

The native interface is version 1. Changing its behavior incompatibly requires
a new interface version and a store build. New action packages can use an
existing interface. The loader runs trusted signed code in the app's runtime;
it does not provide a JavaScript sandbox.

Store builds bundle no action package. An offline kit sets
`NBT_INSTALLER_ACTIONS_FILE` to a signed `.nbtc`; the native build script verifies
and embeds it. The manager kit builder builds and signs that package with the
dedicated installer-core key. Rust, cargo-ndk, UniFFI, JNA and EAS native build
pins remain required.

The public key is in the car-install module's Android and iOS resources, matching
`installer/release/installer-core-public.pem`. The manager public key retains
its separate role of verifying manager releases. Private signing keys never
enter the app or the car.

Release order: publish a compatible signed installer core, verify that the
catalog lists it, then ship the store build requiring downloaded actions.
Older store builds continue using their existing native installer flow.
