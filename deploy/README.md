# `deploy`

Everything that puts the service on the Ubuntu server: installer, systemd unit,
nginx site.

- `deploy.sh`: From a workstation: copy this checkout to the box and run the
  installer there.
- `email-verifier.service`: Systemd unit for the email verifier.
- `install.sh`: Installs or updates the service on the server.
- `nginx-site.conf`: The nginx site. `install.sh` puts the domain and port in.

## See it live

- [check if an email is deliverable](https://emailverifier.loganbesecker.com/): try a check in the browser
- [$0.00001 email checks](https://emailverifier.loganbesecker.com/pricing): what a verdict costs
