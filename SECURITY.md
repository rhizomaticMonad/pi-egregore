# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities, credential leaks, or remote-access bugs (for example in `ops/text-me` or `ops/sync`).

Instead, use GitHub's private **Security Advisories** ("Report a vulnerability") on [rhizomaticMonad/pi-egregore](https://github.com/rhizomaticMonad/pi-egregore/security/advisories/new), including:

- Affected component or file path
- Steps to reproduce or minimal proof of concept
- Potential impact

## Scope Notes

- **Pi** remains the host for model calls, tool permissions, and API credentials; this suite stores only local UI preferences (`pi-egregore.json`, `pi-composer.json`, `pi-tasks.json`) and session branch entries.
- Optional remote bridges (`ops/text-me`) are intended for private tailnets only and must never be exposed directly to the public internet.
