import { sshExec } from '../e2e/helpers/vm';

export const VM = 'fedora-full';
export const DEMO_DIR = '/home/test/stacks';
export const BACKUP_DIR = `${DEMO_DIR}/backups`;

const MARKER = `${DEMO_DIR}/.screenshots-demo`;
const LABEL = 'cockpit-compose.screenshots';

/**
 * Stand-ins for the real images, so nothing large is downloaded: each is a small image
 * built from busybox that carries the real name, prints these log lines and then waits.
 */
const IMAGES: Record<string, { log: string[]; fails?: boolean }> = {
  'nextcloud:31-apache': {
    log: [
      'Configuring Redis as session handler',
      'Initializing nextcloud 31.0.4 ...',
      'New nextcloud instance',
      'Installing with PostgreSQL database',
      'Nextcloud was successfully installed',
      "[mpm_prefork:notice] AH00163: Apache/2.4.62 (Debian) PHP/8.3.20 configured -- resuming normal operations",
      '172.20.0.1 - - "GET /status.php HTTP/1.1" 200 1204',
      '172.20.0.1 - admin "PROPFIND /remote.php/dav/files/admin/ HTTP/1.1" 207 3318',
      'WARN  Memory cache not configured for file locking, using the database',
      '172.20.0.1 - admin "PUT /remote.php/dav/files/admin/Photos/lake.jpg HTTP/1.1" 201 512',
      '172.20.0.1 - admin "GET /apps/files/ HTTP/1.1" 200 11873',
      'ERROR Could not reach the update server: connection timed out',
      '172.20.0.1 - - "GET /status.php HTTP/1.1" 200 1204',
    ],
  },
  'postgres:17': {
    log: [
      'PostgreSQL Database directory appears to contain a database; Skipping initialization',
      'LOG:  starting PostgreSQL 17.4 on x86_64-pc-linux-gnu, 64-bit',
      'LOG:  listening on IPv4 address "0.0.0.0", port 5432',
      'LOG:  database system was shut down cleanly',
      'LOG:  database system is ready to accept connections',
      'LOG:  checkpoint starting: time',
      'LOG:  checkpoint complete: wrote 44 buffers (0.3%)',
    ],
  },
  'redis:8': {
    log: [
      '* Redis version=8.0.0, bits=64, just started',
      '* Running mode=standalone, port=6379.',
      '* Server initialized',
      '* Ready to accept connections tcp',
    ],
  },
  'grafana/grafana:11.6.0': {
    log: ['logger=settings level=info msg="Starting Grafana" version=11.6.0', 'logger=http.server level=info msg="HTTP Server Listen" address=[::]:3000'],
  },
  'prom/prometheus:v3.3.0': {
    log: ['level=INFO msg="Starting Prometheus Server" version=3.3.0', 'level=INFO msg="Server is ready to receive web requests."'],
  },
  'prom/node-exporter:v1.9.1': {
    log: ['level=INFO msg="Starting node_exporter" version=1.9.1', 'level=ERROR msg="failed to open rootfs" path=/host err="permission denied"'],
    fails: true,
  },
  'jellyfin/jellyfin:10.10.7': {
    log: ['[INF] Main: Jellyfin version: 10.10.7', '[INF] Main: Startup complete 0:00:06.41'],
  },
  'homeassistant/home-assistant:2025.4': {
    log: ['INFO (MainThread) [homeassistant.bootstrap] Home Assistant initialized in 4.18s'],
  },
  'paperlessngx/paperless-ngx:2.15': {
    log: ['[INFO] Paperless-ngx docker container starting...', '[INFO] [celery.worker] ready.'],
  },
  'gitea/gitea:1.23': {
    log: ['[I] Starting new Web server: tcp:0.0.0.0:3000'],
  },
};

/** What the dashboard should show for a stack; "down" ones only exist as files. */
type DemoState = 'up' | 'paused' | 'stopped' | 'down';

interface DemoStack { state: DemoState; files: Record<string, string> }

const simple = (name: string, image: string, port: string, volume: string) => `services:
  ${name}:
    image: ${image}
    restart: unless-stopped
    ports:
      - "${port}"
    volumes:
      - data:${volume}

volumes:
  data:
`;

const compose = (state: DemoState, yaml: string): DemoStack => ({ state, files: { 'docker-compose.yml': yaml } });

const STACKS: Record<string, DemoStack> = {
  nextcloud: {
    state: 'up',
    files: {
      'docker-compose.yml': `services:
  app:
    image: nextcloud:31-apache
    restart: unless-stopped
    ports:
      - "8080:80"
    environment:
      POSTGRES_HOST: db
      POSTGRES_DB: nextcloud
      POSTGRES_USER: nextcloud
      POSTGRES_PASSWORD: \${DB_PASSWORD}
      NEXTCLOUD_TRUSTED_DOMAINS: \${DOMAIN}
      REDIS_HOST: cache
    volumes:
      - html:/var/www/html
    depends_on:
      - db
      - cache

  db:
    image: postgres:17
    restart: unless-stopped
    environment:
      POSTGRES_DB: nextcloud
      POSTGRES_USER: nextcloud
      POSTGRES_PASSWORD: \${DB_PASSWORD}
    volumes:
      - db:/var/lib/postgresql/data

  cache:
    image: redis:8
    restart: unless-stopped

volumes:
  html:
  db:
`,
      '.env': `DOMAIN=cloud.example.com
DB_PASSWORD=change-me
TZ=Europe/Berlin
`,
    },
  },
  monitoring: compose('up', `services:
  grafana:
    image: grafana/grafana:11.6.0
    ports:
      - "3000:3000"
    volumes:
      - grafana:/var/lib/grafana

  prometheus:
    image: prom/prometheus:v3.3.0
    ports:
      - "9091:9090"

  node-exporter:
    image: prom/node-exporter:v1.9.1

volumes:
  grafana:
`),
  jellyfin: compose('up', simple('jellyfin', 'jellyfin/jellyfin:10.10.7', '8096:8096', '/config')),
  homeassistant: compose('up', simple('homeassistant', 'homeassistant/home-assistant:2025.4', '8123:8123', '/config')),
  paperless: compose('paused', simple('webserver', 'paperlessngx/paperless-ngx:2.15', '8010:8000', '/usr/src/paperless/data')),
  gitea: compose('stopped', simple('gitea', 'gitea/gitea:1.23', '3001:3000', '/data')),
  vaultwarden: compose('down', simple('vaultwarden', 'vaultwarden/server:1.33.2', '8222:80', '/data')),
  immich: compose('down', simple('immich', 'ghcr.io/immich-app/immich-server:v1.131.3', '2283:2283', '/data')),
  'uptime-kuma': compose('down', simple('uptime-kuma', 'louislam/uptime-kuma:1', '3002:3001', '/app/data')),
  pihole: compose('down', simple('pihole', 'pihole/pihole:2025.03.0', '8053:80', '/etc/pihole')),
  freshrss: compose('down', simple('freshrss', 'freshrss/freshrss:1.26.1', '8084:80', '/var/www/FreshRSS/data')),
};

const ssh = (command: string, timeout = 120_000) => sshExec(VM, command, timeout);
const b64 = (text: string) => Buffer.from(text).toString('base64');
const upload = (path: string, text: string) => `echo ${b64(text)} | base64 -d > ${path}`;

// The health check runs at the start only: each run is an event, and would fill the events picture.
function dockerfile(log: string[], fails = false): string {
  const wait = fails ? 'sleep 1; exit 1' : "trap 'exit 0' TERM; tail -f /dev/null & wait";
  const script = `while read -r line; do echo "$line"; sleep 0.1; done < /demo.log\n${wait}\n`;
  return [
    'FROM busybox:latest',
    `LABEL ${LABEL}=1`,
    `RUN echo ${b64(`${log.join('\n')}\n`)} | base64 -d > /demo.log && echo ${b64(script)} | base64 -d > /demo.sh`,
    ...(fails ? [] : ['HEALTHCHECK --interval=1h --start-period=1m --start-interval=1s CMD true']),
    'CMD ["sh", "/demo.sh"]',
    '',
  ].join('\n');
}

/** Removes everything setUpDemo() made. Does nothing if the demo is not there. */
export async function tearDownDemo(): Promise<void> {
  const present = await ssh(`test -e ${MARKER} && echo yes || true`);
  if (!present.trim()) return;
  const started = Object.keys(STACKS).filter(name => STACKS[name].state !== 'down');
  for (const name of started) {
    await ssh(`cd ${DEMO_DIR}/${name} && docker compose unpause >/dev/null 2>&1; docker compose down -v --remove-orphans 2>&1`);
  }
  await ssh(`ids=$(docker images -q --filter label=${LABEL}=1 | sort -u); test -z "$ids" || docker rmi -f $ids; rm -rf ${DEMO_DIR}`);
}

/** Creates the demo stacks and puts each one in its state. Replaces a demo left up by --keep. */
export async function setUpDemo(): Promise<void> {
  await tearDownDemo();

  if ((await ssh(`test -e ${DEMO_DIR} && echo yes || true`)).trim()) {
    throw new Error(`${DEMO_DIR} exists in the VM but was not made by this script; move it away first`);
  }
  // Other stacks would be in the pictures.
  const others = (await ssh('docker ps -a --format "{{.Names}}"')).split('\n').filter(Boolean);
  if (others.length) throw new Error(`Take these containers in the VM down first: ${others.join(', ')}`);
  for (const image of Object.keys(IMAGES)) {
    const found = await ssh(`docker image inspect ${image} --format '{{index .Config.Labels "${LABEL}"}}' 2>/dev/null || true`);
    if (found.trim() && found.trim() !== '1') throw new Error(`The VM already has a real ${image} image; remove it first`);
  }

  await ssh([`mkdir -p ${BACKUP_DIR}`, `touch ${MARKER}`].join(' && '));
  await ssh('docker image inspect busybox:latest >/dev/null 2>&1 || docker pull busybox:latest');
  await Promise.all(Object.entries(IMAGES).map(([image, { log, fails }]) =>
    ssh(`echo ${b64(dockerfile(log, fails))} | base64 -d | docker build -q -t ${image} -`)));

  for (const [name, { files }] of Object.entries(STACKS)) {
    const dir = `${DEMO_DIR}/${name}`;
    await ssh([`mkdir -p ${dir}`, ...Object.entries(files).map(([file, text]) => upload(`${dir}/${file}`, text))].join(' && '));
  }
  for (const [name, { state }] of Object.entries(STACKS)) {
    if (state === 'down') continue;
    const after = state === 'paused' ? ' && docker compose pause' : state === 'stopped' ? ' && docker compose stop' : '';
    await ssh(`cd ${DEMO_DIR}/${name} && (docker compose up -d --pull never${after}) 2>&1`);
  }
  // Let the health checks settle, so nothing is still "starting" in a picture.
  await ssh('for i in $(seq 30); do docker ps --filter health=starting -q | grep -q . || exit 0; sleep 1; done; true');
}
