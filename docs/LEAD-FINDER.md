# Lead Finder

Turns a public directory page into an import file. Issue #13.

The reason it exists, and the reason it reads directories instead of buying
data, is in `docs/NEXT-STEPS.md` under "Where leads come from instead".

## Run it

```bash
npm run find-leads -- --brand drdsports --country Canada \
  https://www.bcschoolsports.ca/contact/school-board-athletic-pe-district-contacts
```

You can pass several URLs in one run. Useful options:

| Option | What it does |
|---|---|
| `--brand <id>` | The brand's ICP buyer roles decide who is relevant |
| `--roles "Convenor,Coach"` | Adds roles to the brand's list (it does not replace it) |
| `--company "..."` | Organisation name. Defaults to the page's site name |
| `--out <dir>` | Where to write the output. Default `tmp/finder/` |
| `--import --api <url>` | Also posts the file to `/v1/import`. The API key goes in `DRD_API_TOKEN` |

It writes:

- `leads.csv`: in the importer's format.
- `report.json`: every address it found, and why each one it skipped was skipped.
- `evidence/`: for each page, an HTML snapshot, a PDF (when Chrome is installed or `CHROMIUM_PATH` is set) and a JSON note of the URL and the time it was fetched. File names carry a hash of what was saved.

## What it does for each page

1. **Checks `robots.txt`.** A page that `robots.txt` disallows is skipped. So is a site whose `robots.txt` answers with a server error. It waits 2 seconds between pages on the same site.
2. **Saves evidence** before reading anything.
3. **Refuses the whole page** if it carries a notice refusing unsolicited or commercial mail. "Do not send unsolicited…", "not to be used for marketing", "internal use only" and similar all count. The check errs towards refusing.
4. **Keeps a named person whose published title fits the brand's buyer roles.** When a card shows no title, the page's own heading counts if it names a role, such as "School Board Athletic / PE District Contacts". It skips shared mailboxes (`info@`, `office@`…), addresses with no name beside them, and roles the brand does not sell to.
5. **Fills all four `implied_publication` fields:** `source_url`, `evidence_ref`, `role_relevance` and `anti_solicitation_checked`.

## What it does not do

- **It does not write to the database.** Rows go through `/v1/import` like any other file. That means `consent.js`, the suppression list, the MX check and the duplicate check all apply to them. A row missing any of the four fields is rejected there, and `npm run test:finder` proves it.
- **It does not import by default.** Before importing, a person should open `leads.csv` and the evidence. The refusal check reads the directory page itself, not the site's terms page, which can also refuse mail.
- **It does not send anything.**
- **It does not follow links or crawl.** It reads exactly the URLs you give it.

## Checked against a real page

On 14 Dec 2026 it was run, without importing, on the BC School Sports district contacts page. It found 6 addresses and kept 6. Each had a name, and its role came from either the card or the page heading. Other directory layouts will need checking the same way: run it, read `report.json`, and look at what was skipped.
