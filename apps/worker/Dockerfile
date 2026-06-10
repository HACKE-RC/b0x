FROM docker.io/cloudflare/sandbox:0.12.1-python

USER root

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates curl git jq ripgrep rsync unzip \
  && rm -rf /var/lib/apt/lists/*

RUN curl -LsSf https://astral.sh/uv/install.sh | sh \
  && ln -sf /root/.local/bin/uv /usr/local/bin/uv \
  && ln -sf /root/.local/bin/uvx /usr/local/bin/uvx

RUN cat > /usr/local/bin/b0x-browser <<'SCRIPT' && chmod +x /usr/local/bin/b0x-browser
#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

function usage() {
  console.error("usage: b0x-browser <screenshot|pdf|extract|goto> <url?> [--output file]");
  process.exit(2);
}

const args = process.argv.slice(2);
const action = args.shift();
if (!action) usage();

const configPath = process.env.B0X_BROWSER_CONFIG || "/workspace/.b0x/browser.json";
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
let output;
const cleaned = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--output") {
    output = args[++i];
  } else {
    cleaned.push(args[i]);
  }
}

async function request(route, body) {
  const res = await fetch(`${config.baseUrl}${route}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.token}`,
    },
    body: JSON.stringify(body || {}),
  });
  if (!res.ok) {
    throw new Error(`${res.status} ${await res.text()}`);
  }
  return res;
}

(async () => {
  if (action === "goto") {
    const url = cleaned[0];
    if (!url) usage();
    const res = await request(`/api/sandboxes/${config.sandboxId}/browser/run`, { action, url });
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (action === "extract") {
    const url = cleaned[0];
    const res = await request(`/api/sandboxes/${config.sandboxId}/browser/run`, { action, url });
    const json = await res.json();
    const text = JSON.stringify(json, null, 2);
    if (output) fs.writeFileSync(output, text);
    else console.log(text);
    return;
  }

  if (action === "screenshot" || action === "pdf") {
    const url = cleaned[0];
    const res = await request(`/api/sandboxes/${config.sandboxId}/browser/run`, { action, url });
    const json = await res.json();
    if (output && json.contentBase64) {
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, Buffer.from(json.contentBase64, "base64"));
    } else {
      console.log(JSON.stringify(json, null, 2));
    }
    return;
  }

  usage();
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
SCRIPT

WORKDIR /workspace

