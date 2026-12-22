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
  - "2026-27 FPL Monthly Plant Allocations.xlsx"
  - "2026-27-FPL-FA Register .xlsx"
Use list_folder_content_by_folder_id to get the current file IDs by name, then
get_file_content (returns tab-separated text).

## 2. Regenerate the data
Save the text Box returns for each allocation register, unedited, into an empty scratch folder
(not the repo) as:
- `kal_2025-26.tsv`, `kal_2026-27.tsv`
- `perth_2026-27.tsv`

Later years follow the same names. Then run:

    node tools/build_ut.cjs <folder>            # dry run: prints changes and gate results
    node tools/build_ut.cjs <folder> --write    # writes index.html, only if every gate passes

Do not write a new parser. `tools/parse_registers.cjs` handles every sheet layout, and
`tools/plant_map.json` holds each plant's category and description. How the registers work:
- The month is the sheet name ("Jul 26", "Jan-26", "Dec26", "2607"). The MONTH and "Allocations
  for" labels inside a sheet are often left over from an earlier month.
- Each Kalgoorlie sheet has two blocks: Kalgoorlie plant, then Perth plant on Kalgoorlie jobs
  ("Items in Blue are PERTH assets"). Both count.
- The Perth register counts from Jul 2026. Earlier months show Perth plant only where the
  Kalgoorlie register charged it.
- Only completed months are used. The next month's sheet starts as a copy of the last one.
- The script also writes UTREG/UTPER, the last month held for each register.
- Leave DATA.A, MAN, PD and the transfer model untouched.

## 3. VALIDATION GATES (all must pass, or publish nothing)
1. `build_ut.cjs` exits 0. It checks that:
   - every sheet adds up to the total printed on it, and every row to its own day count;
   - no register sheet is missing and no hire sits under a column with no job number;
   - each month already on the board is within +/-40% on days and value, comparing the same
     registers on both sides. If the board had no Kalgoorlie sheet for a month yet, only the
     Perth register is compared, and the new sheet must match its printed total.
2. `node -c` on the inline <script> parses with no error.
3. index.html still contains `const UT=`, `const PD=`, `const DATA=`, and the asset count in
   DATA.A is within +/-3 of the current build.
4. `node tools/smoke.cjs` passes (150+ asset rows, Plant Utilisation renders, no page errors,
   no horizontal scroll, desktop and phone widths).
If ALL pass and index.html changed: commit, push, and redeploy production (create_deployment,
gitSource main). If index.html did not change, there is nothing to publish.
If ANY fail: discard changes, do not push, do not deploy, and message the user:
"Nightly Box pull: rebuild failed <gate> — production left unchanged."
Never edit the scripts or loosen a gate during a nightly run to make it pass.

## 4. Report
Message the user a one-line summary: what months/figures changed, or that nothing changed,
or which gate failed. Include any "Worth checking in the registers" lines that are new. Never auto-publish a rebuild that failed a gate.
