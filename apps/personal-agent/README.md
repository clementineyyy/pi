# pi Personal Agent

The PC workbench centers on conversations. Conversations and agent work run in a cloud service, so closing the browser or
shutting down the PC does not stop an accepted task. The service uses pi durable to save conversation entries, task
checkpoints, and submissions before acknowledging them, then resumes unfinished work after a process restart. The browser
reconnects to a conversation event stream and receives a fresh snapshot before live updates. The browser does not receive
provider credentials.

The current host is an Alibaba Cloud ECS instance running one writable service instance.
MySQL data is stored under `/srv/personal-agent/mysql` on the server's persistent ESSD system disk. MySQL is reachable
only on the private Docker network. Caddy terminates HTTPS and requires Basic Auth before forwarding traffic. The agent
accepts API requests only from loopback or from Caddy's shared proxy token. Multi-instance work distribution and
zero-downtime failover are outside this first runtime.

## Runtime configuration

Set these values in the service's runtime secret/configuration mechanism before starting it:

- `AGENT_MODEL_ENDPOINT`: model API base URL.
- `AGENT_MODEL_ID`: model identity supported by pi-ai.
- `AGENT_MODEL_API_KEY`: provider credential.
- `AGENT_SEARCH_MCP_URL`: optional MCP server endpoint that exposes public web search.
- `AGENT_SEARCH_MCP_TOKEN`: optional MCP authorization token.
- `AGENT_SEARCH_MCP_KEYLESS`: set to `true` to send the Tavily keyless access header.
- `AGENT_SEARCH_MCP_TOOL`: optional exact MCP tool name.
- `AGENT_PC_COMPANION_TOKEN`: shared bearer token for the Windows PC companion. Use a unique random value with at least
  32 characters and configure the same value only on the cloud service and owner's PC.
- `AGENT_HOST`: bind address. Use `0.0.0.0` inside Compose; local runs default to `127.0.0.1`.
- `AGENT_DATABASE_URL`: MySQL connection URL for hosted service state. The Compose example connects to its private
  `mysql` service.

Do not put credentials in source control or browser-visible settings. Store the deployment `.env` file on the server with
owner-only permissions. The service uses a MySQL advisory lock to allow one writable instance at a time. Tasks resume
after a process restart. A public search call may repeat if the process stops before recording its result. Retention,
export, and deletion policy remain tracked in issue #9.

The current MySQL storage adapter rebuilds its read indexes from an append-only MySQL log at startup. This is a simple
single-user persistence path; memory use and recovery time grow with the full history, so it needs a bounded/indexed
storage redesign before retaining a large archive.

## Deploy to the existing Alibaba Cloud server

The target is an Ubuntu 22.04 Alibaba Cloud ECS instance with about 1.7 GiB RAM and a 40 GiB ESSD system disk.
This repository does not create or resize cloud resources. The data directory below is on that persistent ESSD system
disk; do not reset or replace the server without backing it up.

### One-time SSH setup

The local RSA SSH public key is `%USERPROFILE%\.ssh\pi-personal-agent-aliyun-ecs.pub`; its private key stays on this
computer. Import the public key into the ECS key-pair page in the instance's region, then bind it to the instance.
To display the public key in PowerShell, run
`Get-Content "$env:USERPROFILE\.ssh\pi-personal-agent-aliyun-ecs.pub"`. In the ECS console:

1. Add an inbound security-group rule for TCP 22 restricted to your current public IP with a `/32` mask.
2. Bind the imported key pair to the ECS instance. Do not enable password SSH or open port 22 to `0.0.0.0/0`.
3. Verify from this computer with `ssh -i ~/.ssh/pi-personal-agent-aliyun-ecs root@<server-ip>`.

### Install the service

Connect over SSH, then install Docker Engine and Compose from Ubuntu's official package repository if they are not
already installed. Create the persistent application and MySQL data directories:

```sh
sudo apt-get update
sudo apt-get install -y docker.io docker-compose-v2
sudo mkdir -p /srv/personal-agent/app /srv/personal-agent/mysql
sudo chown -R "$USER" /srv/personal-agent
git clone <repository-url> /srv/personal-agent/app
cd /srv/personal-agent/app/apps/personal-agent/deploy/aliyun-ecs
cp .env.example .env
chmod 600 .env
```

Edit `.env` with the domain, model provider, application MySQL password, root MySQL password, Basic Auth credentials,
and a random proxy token. Keep the MySQL password URL-safe (letters and digits) so `AGENT_DATABASE_URL` can be entered
without URL escaping. Generate the Basic Auth hash with
`docker run --rm -it public.ecr.aws/docker/library/caddy:2-alpine caddy hash-password`.
Point the domain's DNS A record to the server's public IP. In the ECS security group allow inbound TCP 80 and 443; do not
publish MySQL port 3306 or the application port 4317.

Start and inspect the containers:

```sh
docker compose --env-file .env up -d --build
docker compose --env-file .env ps
docker compose --env-file .env logs --tail=100 personal-agent caddy mysql
```

The MySQL bind mount must remain `/srv/personal-agent/mysql`. Take an ECS system-disk snapshot before changing the host
or upgrading the system. The MySQL container has a 512 MiB memory limit; monitor the host before enabling heavier tools
or concurrent tasks.

For automatic deployment on pushes to `main`, see [GitHub Actions deployment](deploy/aliyun-ecs/CI-CD.md). It requires
a repository-scoped self-hosted runner installed on the ECS once.

## Local run

Copy or edit `apps/personal-agent/.env` and fill in model and optional MCP values. Set `AGENT_DATABASE_URL` to a local
MySQL database when validating MySQL mode. If it is unset, local development uses the SQLite file in
`.personal-agent-data/`. Build workspace packages with `npm run build`, then run
`npm run start --workspace=pi-personal-agent`.

The live acceptance path requires a working OpenAI-compatible model endpoint and an MCP endpoint with a real public
information search tool. Run it with `npm run test:live --workspace=pi-personal-agent` after setting runtime
configuration. It uses those real services and does not replace the model or search call with fakes.

## Windows PC companion

The companion requires Windows, Node.js 22.19 or newer, PowerShell 7 (`pwsh.exe`), and the same `AGENT_PC_COMPANION_TOKEN`
configured on the cloud service. PowerShell commands run as the Windows account used by the companion service. Cloud
approval is the execution gate; the companion never decides whether a command is safe.

On the PC, open **Windows PowerShell 5.1 as Administrator** from the owner's administrator account and install the
service:

```powershell
.\Install-CompanionService.ps1 -CloudUrl https://your-agent.example.com
```

The installer prompts for the bearer token and service account password, copies the companion runtime into
`%ProgramData%\pi-personal-agent`, restricts that directory to the service account, administrators, and SYSTEM, then
starts an automatic Windows service. It connects before interactive sign-in and resumes polling after network loss. The
local command journal survives service and Windows restarts; interrupted process outcomes are reported as `unknown`.

For foreground development, set `AGENT_PC_COMPANION_URL`, `AGENT_PC_COMPANION_TOKEN`, and optionally
`AGENT_PC_COMPANION_STATE`, then run `npm run companion --workspace=pi-personal-agent`. Remove the service from an
elevated Windows PowerShell 5.1 session with `.\Uninstall-CompanionService.ps1`. Uninstalling keeps its local
configuration and command journal for recovery or manual removal.
