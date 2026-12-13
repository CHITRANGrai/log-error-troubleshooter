# Log error troubleshooter

A raw log is a bad thing to paste into a customer reply. This groups repeated errors, names a likely cause, and writes a sentence the customer can read. The same rules run in the browser and in `troubleshoot.py`.

**Live:** https://log-error-troubleshooter.vercel.app

## What you can try

Load the sample. It is 26 records: 23 error records and 3 info lines that are skipped. They collapse into 10 groups.

- Five proxy timeouts, with different client IPs, become one group.
- Two accounts that hit a 429 stay two groups, because the account name is kept. Northwind has two lines. Harbor has one.
- A Python traceback is one error, not one error per frame. The sample's traceback is grouped as a missing library, `reportlab`, which is the last line.
- Paste your own log. It stays in the browser. Nothing is uploaded.

Then run the same file in Python:

```bash
python troubleshoot.py sample.log
```

## Setup

```bash
python -m http.server 8080
```

Open http://localhost:8080 and choose "Load the sample log." Opening `index.html` from the file explorer cannot fetch `sample.log`.

Python 3.9+ is enough. The script uses only the standard library. With no argument it reads stdin.

## Issues I hit and how I solved them

- **A traceback was about to be counted as many lines.** Indented frames are joined to the `Traceback` line, and the group name comes from the last line.
- **Replacing every number hid the status code.** The first normalizer turned `401` into `<n>`, so the grouped line no longer showed why it matched the credentials rule. Only numbers with four or more digits are removed now. Times and IP addresses still collapse.
- **The word `app` and the word `worker` split one refused connection into two groups.** The process name is part of the signature on purpose. The sample uses `app` for all three, so they group, and the 429s stay split by account so that behavior is visible.

## What I would improve

- Read a file a few thousand lines long without putting it all in the textarea.
- Add a rule only after a new line has been seen twice, so one odd message does not become a confident cause.

## Stack

HTML, CSS, and JavaScript for the page. Python for the script. No packages.
