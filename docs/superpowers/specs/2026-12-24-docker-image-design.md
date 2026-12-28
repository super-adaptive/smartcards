# Docker image and Terraform examples

**Why:** others should be able to deploy Smartcards easily, with every storage backend and integration available
through configuration.

**Agreed with the owner:** a plain `docker run` works on localhost like any web app; the image is private first and public
once a license is chosen. The rest are the builder's calls.

**Approaches:** (1) one image with everything, configured by environment variables: chosen, since the server already is one
process that serves the client. (2) A compiled single binary: smaller, but custom card types are compiled at start with Bun
and icons are read from packages. (3) Separate client and server images: two things to deploy for no gain.

**Goals:** all four storages, OIDC, trackers, card types and MCP work from the image; examples for a Docker host,
Kubernetes and AWS. **Non-goals:** more than one server per storage, a Helm chart, a hosted service, tracker secrets in the
environment (they belong to a board).

## Decisions
- A loopback public URL is allowed when listening on every interface, with a warning at start. The Host guard still refuses
  browsers that use another name. `http` on any other host stays refused.
- The variables are `SMARTCARDS_LISTEN_HOST` and `_LISTEN_PORT`, not `_HOST` and `_PORT`: Kubernetes sets
  `SMARTCARDS_PORT=tcp://…` beside a Service named `smartcards`, which stopped the server in the first trial.
- `/healthz` sits before the Host guard, because probes call by IP. The server listens only with open storage and exits on
  losing it, so one endpoint serves as liveness and readiness.
- The data directory lock names its origin (host name and pid namespace) and is touched every 2 s. Two containers are both
  pid 1, so the pid alone let a second one take over a live directory. A lock of another origin is watched for up to 15 s: a
  touch refuses, silence takes over. A holder that finds its lock taken exits.
- The image runs as user 1000, with a read-only root file system possible. It holds TypeScript source, as Bun runs it.
- Terraform: every example runs one instance and stops the old one before starting the new one.

## Known limits
- The AWS example has only been validated, never applied. `sslmode=require` to RDS encrypts without checking the certificate.
- Terraform state holds the secrets.
- ~~No license yet, so the image must stay private.~~ Licensed AGPL-3.0-only since 2026-12-28; the image carries the license texts.
