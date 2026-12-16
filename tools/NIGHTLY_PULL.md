# Flanco Maintenance Board — nightly Box pull runbook

A scheduled session runs this at 00:00 Australia/Perth. Goal: re-read the plant
registers from Box, repopulate the board's Plant Utilisation and plant data, and
redeploy — but ONLY if the rebuild passes every validation gate below. If any gate
fails, change nothing on production and message the user what failed.

## 0. Set up
- Repo: github.com/christopherbonett-lgtm/FMB (attach with add_repo access "push", clone, work in it).
- Vercel project: "fmb" (team team_WIcgvPFBzQQiWLAaopx8JSQw). Production alias: fmb-xi.vercel.app.
- Pull latest main first; another session also edits this repo (it commits uploaded PDFs to documents/). Merge origin/main before committing.

## 1. Read the registers from Box (match by NAME — IDs change on re-upload)
Box folder: Files > 01 Operations > 04 Assets, Plant & Equipment (id 51609005035).
- Kalgoorlie 02 > 03 Registers (id 372630479905):
  - "00 FKPL Fixed Asset Register.xlsx"
  - "Equipment  Maintenance Data.xlsx"
  - "2026-27 FKPL Monthly Plant Allocation Register.xlsx"  (and "2025-26 ..." for earlier months)
- Perth 01 > 04 Registers (id 46615447081):
  - "2026-27 FPL Monthly Plant Allocations.xlsx"  (and "2025-26 ..." for earlier months)
  - "2026-27-FPL-FA Register .xlsx"
Use list_folder_content_by_folder_id to get the current file IDs by name, then
get_file_content (returns tab-separated text) and save each to tools/registers/.

## 2. Regenerate the data (reuse the existing mapping; refresh only the figures)
The board's current index.html holds `const UT=` (utilisation) and `const PD=` (plant data).
- Build a per-plant lookup from the CURRENT UT: plant_id -> rate, category, fleet, desc.
  DO NOT re-derive category from a prefix — it is asset-specific; reuse the lookup.
- Parse each allocation register's monthly sheets. Each sheet: a header row
  (PLANT ID / ASSET NO / ... / Price Per Day / Job Number), a "MONTH: <Month Year>" row
  with job codes across the day-columns, then plant rows with alternating (days, $value)
  cells per job. Perth sheets put ASSET NO + PLANT NO first and job NAMES in the header
  with job CODES in the row below. Pair each job column with the next ($) column.
- Emit UT.as = [month, plant_id, days_in_month, rate, total_days, total_rev, category, fleet, desc]
  and UT.al = [month, plant_id, job, days, rev]; merge UT.jobs (keep existing names, add new codes).
  Months come from the sheet's MONTH label; the board currently spans 2025-07..2026-11.
- Leave the asset roster (DATA.A), MAN, and the transfer model untouched. Keep UTREG/UTPER.
- Optionally refresh PD figures (cost, NBV, maintenance spend, daily rate) from the FA +
  maintenance registers, keyed by asset number; if unsure, leave PD as-is.

## 3. VALIDATION GATES (all must pass, or publish nothing)
1. `node -c` on the inline <script> parses with no error.
2. index.html still contains `const UT=`, `const PD=`, `const DATA=`, and the asset
   count in DATA.A is within +/-3 of the current build.
3. For every month present in BOTH old and new UT, new total days is within +/-40% of old,
   and new total revenue is within +/-40% of old. (Catches a broken parse.)
4. A Playwright smoke test loads index.html with /api/data stubbed to {} and sees:
   150+ asset rows, the Plant Utilisation page renders, 0 page errors, no horizontal scroll.
If ALL pass: commit, push, and redeploy production (create_deployment, gitSource main).
If ANY fail: discard changes, do not push, do not deploy, and message the user:
"Nightly Box pull: rebuild failed <gate> — production left unchanged."

## 4. Report
Message the user a one-line summary: what months/figures changed, or that nothing changed,
or which gate failed. Never auto-publish a rebuild that failed a gate.
