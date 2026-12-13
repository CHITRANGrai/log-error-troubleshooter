#!/usr/bin/env python3
"""Group error lines and suggest the first check.

Keep the rule order aligned with app.js. Numbers, times, and IP addresses
are removed before grouping so retries of the same error land together.
Account names are kept, so the same limit on two accounts stays two groups.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

RULES = [
    {
        "id": "upstream-timeout",
        "pattern": r"upstream timed out|upstream prematurely closed|connect\(\) failed",
        "title": "The proxy could not reach the app",
        "cause": "A reverse proxy gave up waiting for the process behind it.",
        "customer": "The front of the site is up, but the app behind it did not answer in time. We are checking that the app process is running. This is on our side.",
        "checks": [
            "Is the app process running on the upstream host and port?",
            "Did that host or port change in the proxy config?",
            "Is the proxy timeout shorter than a legitimately slow request?",
        ],
    },
    {
        "id": "connection-refused",
        "pattern": r"ECONNREFUSED",
        "title": "Nothing is listening",
        "cause": "The program reached a host and port, and nothing accepted the connection.",
        "customer": "A connection was refused, which means the service we tried to reach was not accepting calls. We are checking that it is started and that the port is correct.",
        "checks": [
            "Is the service on that host and port running?",
            "Is the host name still correct after a restart?",
        ],
    },
    {
        "id": "address-in-use",
        "pattern": r"EADDRINUSE",
        "title": "The port is already taken",
        "cause": "The app could not start because another process already has that port.",
        "customer": "The app did not start because its port is already in use. We will free that port or start it on the port we actually intended. You do not need to change anything on your side.",
        "checks": [
            "Find the process already bound to the port.",
            "Stop the old copy, or change the port in one place only.",
        ],
    },
    {
        "id": "disk-full",
        "pattern": r"ENOSPC|no space left on device",
        "title": "The disk is full",
        "cause": "The process could not write because the disk has no space left.",
        "customer": "The server ran out of disk space, so it could not write. We are clearing space. This is on our side, and retrying the same action will fail until that is done.",
        "checks": [
            "Check inode and byte usage, not only the folder you expect.",
            "Clear logs or expand the disk, then retry one write.",
        ],
    },
    {
        "id": "out-of-memory",
        "pattern": r"out of memory|OOMKilled|Cannot allocate memory|JavaScript heap out of memory",
        "title": "The process ran out of memory",
        "cause": "The process used more memory than it was allowed and was stopped.",
        "customer": "The app ran out of memory and was stopped. We are looking at what grew and at the memory limit. Please retry after we confirm it is back.",
        "checks": [
            "Look at the memory limit and the last heap or container size.",
            "Find the request or job that grew, rather than raising the limit blindly.",
        ],
    },
    {
        "id": "missing-module",
        "pattern": r"ModuleNotFoundError|Cannot find module",
        "title": "A library is missing",
        "cause": "The code imported a package that is not installed in the environment that ran it.",
        "customer": "The app is missing a library it expected to be installed. We are fixing the install. This is not a problem with your account.",
        "checks": [
            "Read the module name on the last line of the traceback.",
            "Install it in the same environment that runs the worker, then restart.",
        ],
    },
    {
        "id": "certificate",
        "pattern": r"certificate has expired|certificate expired|CERT_HAS_EXPIRED",
        "title": "The certificate is not valid",
        "cause": "The TLS certificate is expired or no longer trusted, so clients stop before the app runs.",
        "customer": "The secure certificate for the site is no longer valid, so browsers stop before the app loads. We are renewing it. Do not turn off certificate checks to get around this.",
        "checks": [
            "Read the expiry date on the certificate the public host presents.",
            "Renew it and reload the proxy. Do not advise the customer to bypass the warning.",
        ],
    },
    {
        "id": "permission",
        "pattern": r"permission denied|EACCES",
        "title": "The process cannot use that file",
        "cause": "The user running the process cannot read or write that path.",
        "customer": "The app was blocked from a file or folder it needs. We are checking permissions. This is not your password.",
        "checks": [
            "See which user the process runs as.",
            "Check read and write on that path, then retry once.",
        ],
    },
    {
        "id": "deadlock",
        "pattern": r"deadlock|lock wait timeout",
        "title": "Two database updates waited on each other",
        "cause": "Two transactions locked rows the other needed, and one was cancelled.",
        "customer": "Two updates waited on each other and one was cancelled. Your data was not half-saved. Please retry the action once. We are looking at the query that held the lock.",
        "checks": [
            "Retry the cancelled transaction once.",
            "Find the other query that held the lock. Do not retry in a tight loop.",
        ],
    },
    {
        "id": "unauthorized",
        "pattern": r"HTTP/1\.[01] 401|\b401\b|unauthorized",
        "title": "The credentials were rejected",
        "cause": "The caller presented a missing or rejected token.",
        "customer": "The API key or login was not accepted. Create a new key, update the integration, and try one call. The old key will keep failing. Please do not paste the key into chat.",
        "checks": [
            "Confirm the header is present and is for this environment, not the sandbox.",
            "401 is credentials. 403 is permissions or a rate limit on some APIs. 404 is a missing name.",
        ],
    },
    {
        "id": "forbidden",
        "pattern": r"HTTP/1\.[01] 403|\b403\b|forbidden",
        "title": "The account is not allowed",
        "cause": "The caller was recognized and then refused.",
        "customer": "The account was recognized, but it is not allowed to do that. We will check the role. A new password will not change a missing permission.",
        "checks": [
            "Check the role or token scopes.",
            "On GitHub, also read the rate-limit headers, because a used-up limit can be a 403.",
        ],
    },
    {
        "id": "rate-limit",
        "pattern": r"\b429\b|Too Many Requests|rate limit",
        "title": "Too many requests",
        "cause": "The caller sent more requests than the limit allows in this window.",
        "customer": "This account sent more requests than the limit allows. Wait before trying again. Retrying immediately will keep failing, and the data itself is fine.",
        "checks": [
            "Read Retry-After if it is present, then send one call.",
            "If two account names appear, they are separate groups. Fix the noisy one first.",
        ],
    },
    {
        "id": "traceback",
        "pattern": r"Traceback \(most recent call last\)",
        "title": "The app hit an unexpected exception",
        "cause": "An exception was not handled. The last line of the traceback is the type and message.",
        "customer": "The app hit an unexpected error and recorded the details. We use that record to find the line that failed. Please do not repeat the action until we confirm it is safe.",
        "checks": [
            "Read the last line, not the first frame.",
            "Match that type to a known fix before changing configuration.",
        ],
    },
]

COMPILED = [(rule, re.compile(rule["pattern"], re.I)) for rule in RULES]


def records_from(text: str) -> list[str]:
    lines = text.splitlines()
    records = []
    index = 0
    while index < len(lines):
        line = lines[index].rstrip()
        if not line.strip():
            index += 1
            continue
        if line.startswith("Traceback"):
            block = [line]
            index += 1
            while index < len(lines) and (
                lines[index].startswith((" ", "\t"))
                or re.match(r"^[A-Za-z_.]*(Error|Exception):", lines[index])
            ):
                block.append(lines[index].rstrip())
                index += 1
            records.append("\n".join(block))
            continue
        records.append(line)
        index += 1
    return records


def normalize(text: str) -> str:
    text = re.sub(r"\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}Z?", "<time>", text)
    text = re.sub(r"\b\d{1,3}(?:\.\d{1,3}){3}\b", "<ip>", text)
    text = re.sub(r"\b\d{4,}\b", "<n>", text)
    return re.sub(r"\s+", " ", text).strip()


def is_noise(record: str) -> bool:
    return bool(re.search(r"\bINFO\b", record)) and not re.search(r"\b(ERROR|FATAL)\b", record)


def classify(record: str):
    if is_noise(record):
        return None
    for rule, pattern in COMPILED:
        if pattern.search(record):
            return rule
    if re.search(r"\b(ERROR|FATAL|Exception)\b", record):
        return {
            "id": "unmatched",
            "title": "No rule matched this error",
            "cause": "The line looks like an error, and none of the patterns cover it yet.",
            "customer": "We have the error text and we are matching it to a known cause before we change anything.",
            "checks": ["Read the line and the ones around it.", "Add a rule only after the cause is confirmed."],
        }
    return None


def signature(record: str) -> str:
    if record.startswith("Traceback"):
        last = [line for line in record.splitlines() if line.strip()][-1]
        return normalize(last)
    return normalize(record.splitlines()[0])


def analyze(text: str) -> dict:
    grouped = {}
    order = []
    noise = 0
    considered = 0
    for record in records_from(text):
        considered += 1
        rule = classify(record)
        if rule is None:
            if is_noise(record):
                noise += 1
            continue
        key = (rule["id"], signature(record))
        if key not in grouped:
            grouped[key] = {"rule": rule, "signature": key[1], "count": 0, "sample": record}
            order.append(key)
        grouped[key]["count"] += 1
    groups = [grouped[key] for key in order]
    groups.sort(key=lambda item: (-item["count"], item["rule"]["title"]))
    return {"groups": groups, "noise": noise, "records": considered}


def render(report: dict) -> str:
    lines = [
        f"{report['records']} records. {sum(group['count'] for group in report['groups'])} matched an error. {report['noise']} info lines skipped.",
        f"{len(report['groups'])} groups.",
        "",
    ]
    for group in report["groups"]:
        rule = group["rule"]
        lines.append(f"[{group['count']}] {rule['title']}")
        lines.append(f"    {group['signature']}")
        lines.append(f"    Cause: {rule['cause']}")
        lines.append(f"    Tell the customer: {rule['customer']}")
        for check in rule["checks"]:
            lines.append(f"    - {check}")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def main() -> None:
    if len(sys.argv) > 1:
        text = Path(sys.argv[1]).read_text(encoding="utf-8")
    else:
        text = sys.stdin.read()
    sys.stdout.write(render(analyze(text)))


if __name__ == "__main__":
    main()
