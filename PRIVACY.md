# Privacy policy

OptiHelx has no accounts, no telemetry, no ads and no server of its own. What it reads from your computer, its reports and its change log stay on your computer, in `%APPDATA%\optihelx`.

It connects to other systems only in these cases. As with any connection, the other side sees your IP address.

| When | Connects to | What is sent |
|---|---|---|
| The app opens, or you press "Check for updates". You can turn off the check on opening in Settings. | GitHub | A request for the latest version's file. It carries the name `OptiHelx` and nothing about you or your computer. |
| You press "Update". | GitHub | The download of the installer. |
| You scan Updates or Apps, or update or uninstall something from them. | The sources of the package managers you have installed: winget, pip, npm and Chocolatey | What each of those programs sends on its own. OptiHelx adds nothing. |
| You scan Network, also with "Scan everything". | Google (`8.8.8.8`), Cloudflare (`1.1.1.1`), Quad9 (`9.9.9.9`) and your own DNS server | Pings, a route trace, and lookups of four fixed names: github.com, wikipedia.org, cloudflare.com and microsoft.com. |
| You turn on the speed test in Network. | Cloudflare (`speed.cloudflare.com`) | The download of a test file. |
| You repair the Windows image in Integrity. | Windows Update | What Windows sends to get the damaged files. |

A scan or profile that you schedule makes the same connections as when you start it yourself.

Privacy policies of those services: [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement), [Microsoft](https://privacy.microsoft.com/privacystatement) (winget and Windows Update), [Google Public DNS](https://developers.google.com/speed/public-dns/privacy), [Cloudflare](https://www.cloudflare.com/privacypolicy/), [Quad9](https://www.quad9.net/privacy/policy/), [npm](https://docs.npmjs.com/policies/privacy), [PyPI](https://policies.python.org/pypi.org/Privacy-Notice/) and [Chocolatey](https://chocolatey.org/privacy).

To delete everything OptiHelx stored, uninstall it and delete `%APPDATA%\optihelx`. That also deletes the change log, so undo first anything you want to revert.

Questions: [open an issue](https://github.com/helx-systems/OptiHelx/issues).
