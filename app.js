const LINKS = {
  dashboard: "https://support-health-dashboard.vercel.app",
  api: "https://api-response-lab.vercel.app",
  guide: "https://support-health-guide.vercel.app",
  faq: "https://support-faq-desk.vercel.app",
};

const RULES = [
  ["upstream-timeout", /upstream timed out|upstream prematurely closed|connect\(\) failed/i, "The proxy could not reach the app", "A reverse proxy gave up waiting for the process behind it.", "The front of the site is up, but the app behind it did not answer in time. We are checking that the app process is running. This is on our side.", ["Is the app process running on the upstream host and port?", "Did that host or port change in the proxy config?", "Is the proxy timeout shorter than a legitimately slow request?"]],
  ["connection-refused", /ECONNREFUSED/i, "Nothing is listening", "The program reached a host and port, and nothing accepted the connection.", "A connection was refused, which means the service we tried to reach was not accepting calls. We are checking that it is started and that the port is correct.", ["Is the service on that host and port running?", "Is the host name still correct after a restart?"]],
  ["address-in-use", /EADDRINUSE/i, "The port is already taken", "The app could not start because another process already has that port.", "The app did not start because its port is already in use. We will free that port or start it on the port we actually intended. You do not need to change anything on your side.", ["Find the process already bound to the port.", "Stop the old copy, or change the port in one place only."]],
  ["disk-full", /ENOSPC|no space left on device/i, "The disk is full", "The process could not write because the disk has no space left.", "The server ran out of disk space, so it could not write. We are clearing space. This is on our side, and retrying the same action will fail until that is done.", ["Check inode and byte usage, not only the folder you expect.", "Clear logs or expand the disk, then retry one write."]],
  ["out-of-memory", /out of memory|OOMKilled|Cannot allocate memory|JavaScript heap out of memory/i, "The process ran out of memory", "The process used more memory than it was allowed and was stopped.", "The app ran out of memory and was stopped. We are looking at what grew and at the memory limit. Please retry after we confirm it is back.", ["Look at the memory limit and the last heap or container size.", "Find the request or job that grew, rather than raising the limit blindly."]],
  ["missing-module", /ModuleNotFoundError|Cannot find module/i, "A library is missing", "The code imported a package that is not installed in the environment that ran it.", "The app is missing a library it expected to be installed. We are fixing the install. This is not a problem with your account.", ["Read the module name on the last line of the traceback.", "Install it in the same environment that runs the worker, then restart."]],
  ["certificate", /certificate has expired|certificate expired|CERT_HAS_EXPIRED/i, "The certificate is not valid", "The TLS certificate is expired or no longer trusted, so clients stop before the app runs.", "The secure certificate for the site is no longer valid, so browsers stop before the app loads. We are renewing it. Do not turn off certificate checks to get around this.", ["Read the expiry date on the certificate the public host presents.", "Renew it and reload the proxy. Do not advise the customer to bypass the warning."]],
  ["permission", /permission denied|EACCES/i, "The process cannot use that file", "The user running the process cannot read or write that path.", "The app was blocked from a file or folder it needs. We are checking permissions. This is not your password.", ["See which user the process runs as.", "Check read and write on that path, then retry once."]],
  ["deadlock", /deadlock|lock wait timeout/i, "Two database updates waited on each other", "Two transactions locked rows the other needed, and one was cancelled.", "Two updates waited on each other and one was cancelled. Your data was not half-saved. Please retry the action once. We are looking at the query that held the lock.", ["Retry the cancelled transaction once.", "Find the other query that held the lock. Do not retry in a tight loop."]],
  ["unauthorized", /HTTP\/1\.[01] 401|\b401\b|unauthorized/i, "The credentials were rejected", "The caller presented a missing or rejected token.", "The API key or login was not accepted. Create a new key, update the integration, and try one call. The old key will keep failing. Please do not paste the key into chat.", ["Confirm the header is present and is for this environment, not the sandbox.", "401 is credentials. 403 is permissions or a rate limit on some APIs. 404 is a missing name."]],
  ["forbidden", /HTTP\/1\.[01] 403|\b403\b|forbidden/i, "The account is not allowed", "The caller was recognized and then refused.", "The account was recognized, but it is not allowed to do that. We will check the role. A new password will not change a missing permission.", ["Check the role or token scopes.", "On GitHub, also read the rate-limit headers, because a used-up limit can be a 403."]],
  ["rate-limit", /\b429\b|Too Many Requests|rate limit/i, "Too many requests", "The caller sent more requests than the limit allows in this window.", "This account sent more requests than the limit allows. Wait before trying again. Retrying immediately will keep failing, and the data itself is fine.", ["Read Retry-After if it is present, then send one call.", "If two account names appear, they are separate groups. Fix the noisy one first."]],
  ["traceback", /Traceback \(most recent call last\)/i, "The app hit an unexpected exception", "An exception was not handled. The last line of the traceback is the type and message.", "The app hit an unexpected error and recorded the details. We use that record to find the line that failed. Please do not repeat the action until we confirm it is safe.", ["Read the last line, not the first frame.", "Match that type to a known fix before changing configuration."]],
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function recordsFrom(text) {
  const lines = text.split(/\r?\n/);
  const records = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index].replace(/\s+$/, "");
    if (!line.trim()) {
      index += 1;
      continue;
    }
    if (line.startsWith("Traceback")) {
      const block = [line];
      index += 1;
      while (index < lines.length && (/^[ \t]/.test(lines[index]) || /^[A-Za-z_.]*(Error|Exception):/.test(lines[index]))) {
        block.push(lines[index].replace(/\s+$/, ""));
        index += 1;
      }
      records.push(block.join("\n"));
      continue;
    }
    records.push(line);
    index += 1;
  }
  return records;
}

function normalize(text) {
  return text
    .replace(/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}Z?/g, "<time>")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "<ip>")
    .replace(/\b\d{4,}\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

function isNoise(record) {
  return /\bINFO\b/.test(record) && !/\b(ERROR|FATAL)\b/.test(record);
}

function classify(record) {
  if (isNoise(record)) return null;
  for (const rule of RULES) {
    if (rule[1].test(record)) return rule;
  }
  if (/\b(ERROR|FATAL|Exception)\b/.test(record)) {
    return ["unmatched", null, "No rule matched this error", "The line looks like an error, and none of the patterns cover it yet.", "We have the error text and we are matching it to a known cause before we change anything.", ["Read the line and the ones around it.", "Add a rule only after the cause is confirmed."]];
  }
  return null;
}

function signature(record) {
  if (record.startsWith("Traceback")) {
    const kept = record.split("\n").map((line) => line.trim()).filter(Boolean);
    return normalize(kept[kept.length - 1]);
  }
  return normalize(record.split("\n")[0]);
}

function analyze(text) {
  const grouped = new Map();
  let noise = 0;
  let considered = 0;
  recordsFrom(text).forEach((record) => {
    considered += 1;
    const rule = classify(record);
    if (!rule) {
      if (isNoise(record)) noise += 1;
      return;
    }
    const key = `${rule[0]}|${signature(record)}`;
    if (!grouped.has(key)) {
      grouped.set(key, { rule, signature: signature(record), count: 0, sample: record });
    }
    grouped.get(key).count += 1;
  });
  const groups = [...grouped.values()].sort((a, b) => b.count - a.count || a.rule[2].localeCompare(b.rule[2]));
  return { groups, noise, records: considered };
}

function render(report) {
  const mount = document.querySelector("#report");
  mount.replaceChildren();
  const matched = report.groups.reduce((sum, group) => sum + group.count, 0);
  const kpis = el("div", "kpis");
  [
    ["Records", report.records],
    ["Error lines", matched],
    ["Info skipped", report.noise],
    ["Groups", report.groups.length],
  ].forEach(([label, value]) => {
    const card = el("div", "kpi");
    card.append(el("span", "note", label), el("b", null, String(value)));
    kpis.append(card);
  });
  const summary = el("section", "card");
  summary.append(el("h2", null, "Groups by size"));
  summary.append(el("p", null, "Times, IP addresses, and long numbers are removed before grouping, so retries collapse. Names stay, which is why two accounts that hit a limit stay two groups. Click a bar to open that group."));
  const max = Math.max(1, ...report.groups.map((group) => group.count));
  const bars = el("div", "bars");
  report.groups.forEach((group, index) => {
    const button = el("button", "bar-btn");
    button.type = "button";
    const track = el("span", "track");
    const fill = el("span", "fill");
    fill.style.width = `${(group.count / max) * 100}%`;
    track.append(fill);
    button.append(el("span", null, group.rule[2]), track, el("span", "count", String(group.count)));
    button.addEventListener("click", () => {
      document.querySelectorAll(".bar-btn").forEach((node) => node.setAttribute("aria-pressed", node === button ? "true" : "false"));
      document.querySelectorAll(".group").forEach((node, groupIndex) => node.classList.toggle("active", groupIndex === index));
      document.getElementById(`group-${index}`).scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    bars.append(button);
  });
  const mix = el("div", "mix");
  const err = el("span", "err");
  const info = el("span", "info");
  const total = Math.max(1, report.records);
  err.style.flex = String(matched);
  info.style.flex = String(report.noise);
  err.style.width = `${(matched / total) * 100}%`;
  info.style.width = `${(report.noise / total) * 100}%`;
  mix.append(err, info);
  const legend = el("div", "legend");
  const errKey = el("span", null, `${matched} error lines`);
  const infoKey = el("span", null, `${report.noise} info lines`);
  errKey.prepend(el("i", "swatch"));
  infoKey.prepend(el("i", "swatch"));
  errKey.querySelector(".swatch").style.background = "var(--rose)";
  infoKey.querySelector(".swatch").style.background = "#c8bfb2";
  legend.append(errKey, infoKey);
  summary.append(bars, mix, legend);
  mount.append(kpis, summary);
  report.groups.forEach((group, index) => {
    const card = el("article", "group");
    card.id = `group-${index}`;
    card.append(el("h2", null, group.rule[2]));
    card.append(el("p", "count", `${group.count} ${group.count === 1 ? "line" : "lines"}`));
    card.append(el("p", "sig", group.signature));
    card.append(el("p", null, group.rule[3]));
    const say = el("div", "say");
    say.append(el("strong", null, "What I would tell the customer. "), document.createTextNode(group.rule[4]));
    card.append(say);
    const list = el("ul");
    group.rule[5].forEach((check) => list.append(el("li", null, check)));
    card.append(list);
    mount.append(card);
  });
}

function run() {
  const text = document.querySelector("#log").value;
  const status = document.querySelector("#status");
  if (!text.trim()) {
    status.textContent = "Paste a log or load the sample first.";
    return;
  }
  const report = analyze(text);
  status.textContent = "";
  render(report);
}

document.querySelector("#run").addEventListener("click", run);
document.querySelector("#clear").addEventListener("click", () => {
  document.querySelector("#log").value = "";
  document.querySelector("#report").replaceChildren();
  document.querySelector("#status").textContent = "";
});
document.querySelector("#sample").addEventListener("click", async () => {
  const status = document.querySelector("#status");
  try {
    const response = await fetch("sample.log");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    document.querySelector("#log").value = await response.text();
    status.textContent = "Sample loaded. Grouping it now.";
    run();
  } catch (error) {
    status.textContent = `Could not load sample.log (${error.message}). From this folder run: python -m http.server 8080`;
  }
});

const related = document.querySelector("#related");
[
  ["Support health dashboard", LINKS.dashboard],
  ["API error lab", LINKS.api],
  ["Getting-started guide", LINKS.guide],
  ["FAQ bot", LINKS.faq],
].forEach(([label, href], index) => {
  if (index) related.append(document.createTextNode(" · "));
  const link = el("a", null, label);
  link.href = href;
  related.append(link);
});

document.querySelector("#sample").click();
