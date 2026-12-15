# GitHub Actions deployment

`.github/workflows/personal-agent-deploy.yml` deploys pushes to `main` to the ECS. It uses a repository-scoped
self-hosted GitHub Actions runner on the ECS, so the workflow does not connect to a hard-coded public IP and does not
require opening SSH to GitHub-hosted runner address ranges. The runner connects to GitHub over outbound HTTPS.

The workflow checks out the pushed commit, uses the existing local image in a one-time container to set the deployment
`.env` owner and mode, and verifies the MySQL migration marker before syncing source. This check works even when the
running Personal Agent container is restarting. The workflow then synchronizes source to `/srv/personal-agent/app`,
preserves server-only `.env` files and `.personal-agent-data`, and builds the Personal Agent image. A GitHub-hosted job
pulls the official Envoy image and passes it to the ECS runner as a workflow artifact, so ECS does not need direct
Docker Hub access. Before stopping services, the deployment checks that the server-only Envoy config is a regular file.
Compose then starts from already loaded images without pulling. Before removing MySQL,
it stops the app and backup loop, creates a fresh JSONL backup,
and verifies its manifest hashes and exact match with the current session archives. It starts the app without removing
the MySQL container, checks API readiness, and only then removes the MySQL container, data directory, and image. A failed
backup check restarts the app and leaves MySQL and its data in place. Checked-in `.env.example` templates are still
synchronized. Model credentials stay in the ECS `.env`; they are not added to GitHub. If pushes arrive
during an active deployment, GitHub keeps only the latest pending deployment, so the newest `main` state is deployed
after the current run.

The `personal-agent` and `session-backup` services share the same explicitly tagged image. The workflow builds that
image once before `docker compose up --no-build`, so the backup service never requires a separate, unbuilt image tag.

The Dockerfile orders dependency installation and the monorepo build before the Personal Agent source copy. The ECS
runner's persistent Docker daemon can therefore reuse those image layers for changes limited to `apps/personal-agent`
source. Changes to package manifests, the lockfile, shared `packages/` sources, or the Dockerfile invalidate relevant
layers and may take longer. The workflow prints BuildKit cache status and records sync, image build, restart/readiness,
and total job elapsed time in the Actions run summary. The under-one-minute target applies to warm-cache application
source deployments; it is measured by subsequent GitHub Actions runs and cannot be guaranteed for cache misses.

## One-time Envoy credential configuration

After creating the `pi-deploy` account in step 2 below, create the Envoy config on the ECS. It contains upstream
credentials and must remain outside the repository. Replace the example hosts and bearer values with the production
provider settings before starting the service. If an earlier Compose run created a directory at `envoy.yaml`, remove it
with `sudo rmdir` only when it is empty before running these commands:

```sh
sudo install -d -o pi-deploy -g pi-deploy -m 700 /srv/personal-agent/credential-proxy
sudo test ! -e /srv/personal-agent/credential-proxy/envoy.yaml
sudo install -o 101 -g 101 -m 400 \
  /srv/personal-agent/app/apps/personal-agent/deploy/aliyun-ecs/envoy.example.yaml \
  /srv/personal-agent/credential-proxy/envoy.yaml
sudoedit /srv/personal-agent/credential-proxy/envoy.yaml
sudo chown 101:101 /srv/personal-agent/credential-proxy/envoy.yaml
sudo chmod 400 /srv/personal-agent/credential-proxy/envoy.yaml
```

The pinned Envoy image runs as UID/GID 101. The config file is readable only by that container user and root; the
workflow validates it as Envoy before stopping the running app.

The deployment detects a missing file or a directory at that path before stopping the app.

## One-time runner setup

The workflow will remain queued until a runner with the `personal-agent-deploy` label is online.

1. In this repository, open **Settings → Actions → Runners → New self-hosted runner**. Choose **Linux** and **x64**.
   Use a repository-level runner, not an organization-wide runner.
2. On the ECS, install `rsync` if needed, create a dedicated runner account, and grant it access to Docker and the
   deployed source directory. The deployment workflow also makes the server-only `.env` file owned by this account
   with mode `0600` before Compose reads it; the file contents remain on the server and are never printed in Actions:

   ```sh
   sudo apt-get update
   sudo apt-get install -y git rsync
   if ! id -u pi-deploy >/dev/null 2>&1; then sudo useradd --create-home --shell /bin/bash pi-deploy; fi
   sudo usermod -aG docker pi-deploy
   sudo chown -R pi-deploy:pi-deploy /srv/personal-agent/app
   ```

3. Create the directory where the runner package will be extracted and switch to `pi-deploy`:

   ```sh
   sudo install -d -o pi-deploy -g pi-deploy /opt/pi-personal-agent-runner/actions-runner
   sudo -iu pi-deploy
   cd /opt/pi-personal-agent-runner/actions-runner
   ```

4. Follow GitHub's displayed runner download and extraction commands in that directory. Read the short-lived
   registration token without putting it in shell history, then configure the repository runner and label:

   ```sh
   read -rsp 'Runner registration token: ' RUNNER_TOKEN
   echo
   ./config.sh --url https://github.com/clementineyyy/pi --token "$RUNNER_TOKEN" --name personal-agent-ecs --labels personal-agent-deploy --unattended --work _work
   unset RUNNER_TOKEN
   exit
   ```

   Do not commit or save the registration token in the repository.

5. Install and start the runner service as root from the same directory that contains `svc.sh`:

   ```sh
   cd /opt/pi-personal-agent-runner/actions-runner
   sudo ./svc.sh install pi-deploy
   sudo ./svc.sh start
   ```

6. Confirm the runner appears as **Idle** in the repository's runner settings. A push to `main` should then queue a
   deployment and leave the runner **Active** while it builds.

The runner needs Docker access to rebuild and restart the service. Membership in the `docker` group grants root-equivalent
control of the ECS, so this runner is restricted to this repository and the workflow only runs on trusted pushes to
`main`. Protect `main` so only trusted maintainers can push or merge to it. Do not add pull-request or fork workflows, or
workflows from other repositories, to this runner. The sync deletes repository-path files that are absent from the
checkout; keep server-only configuration in `.env` files or outside `/srv/personal-agent/app`.

Changing the ECS public IP does not affect deployments because the runner maintains its outbound connection to GitHub.
The public website still requires `personalagent.dpdns.org` to resolve to the current ECS IP; update that DNS record or
use a separate dynamic-DNS updater when the address changes.
