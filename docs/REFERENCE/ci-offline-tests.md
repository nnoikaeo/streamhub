# Tests in CI Run Without a Network

In a pull request, `npm test` and `npm run test:rules` can reach only their own machine. Two tests used to look up a real Google host on every run, with a made-up token, and nothing noticed. Those two are fixed. This keeps the next one from getting out.

```text
install packages, CLI and emulator ──► self-test ──► ciOffline.sh <seconds> npm test
      (network)                                              │
                                    network namespace with loopback only
                                    not root, no sudo, no groups, named variables only
                                    probe from the inside ──► the tests and all they start
```

| File | Does |
|---|---|
| [ciOffline.sh](../../scripts/ciOffline.sh) | Runs one command without a network, with a time limit |
| [ciOfflineProbe.mjs](../../scripts/ciOfflineProbe.mjs) | Looks from the inside before the command starts. One thing that is not as expected, and it does not start |
| [ciOfflineSelfTest.sh](../../scripts/ciOfflineSelfTest.sh) | Shows it on the runner in every pull request: programs that are not Node, children of children, `sudo`, another namespace, a time limit, a cancelled run |

| Exit | Meaning |
|---|---|
| 90 | The guard could not be set up. Nothing was started |
| 91 | It was set up, but the probe found a way out. It names it. Nothing was started |
| 124, 137 | The time ran out. Everything that was started is gone |
| Another | That of the command |

## When a test needs something

- **A server of its own:** listen on `127.0.0.1`. That works.
- **A package or a binary:** install it in a step before the tests.
- **An environment variable:** only those named in `ciOffline.sh` pass. Add the name there.
- **A real service:** not in these tests.

A failing test with `ENETUNREACH` or `EAI_AGAIN` tried to leave.

## What this does not do

- It does not report a test that tries and handles the error. The attempt goes nowhere, and the test may still pass.
- Install, lint, type checks and the build keep the network. So do the tests in `deploy.yml`, which this did not change.
- It does not protect files, and it is not a sandbox for code nobody trusts.
- **It is not there on your own machine.** `npm test` at home has the network it always had.
- It needs Linux and `sudo` without a password, as on `ubuntu-latest`. When GitHub changes that, the tests stop with 90. They do not run open.
