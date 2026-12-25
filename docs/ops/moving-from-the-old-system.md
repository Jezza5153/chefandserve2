# Moving over from the old planning system

For the person who does it, also when it is the first time. Everything in the examples is made up;
the same files stand in `tests/fixtures/old-system`.

Two scripts help you:

| Script | What it does |
|---|---|
| `scripts/import-old-shifts.ts` | Brings over future shifts, the chefs on them, and hours that are still open |
| `scripts/compare-old-system.ts` | Puts both systems side by side, per day. It cannot change anything |

The import shows what it would do. It only saves when you add `--execute`. It sends nothing: no mail, no bell,
no push message. The chefs and clients already know these shifts from the old system.

The words the scripts print are Dutch, because the office reads them.

## The plan in short

1. Choose the **cut-over date**: the first day of work that this system bills and pays. A Monday, at least three weeks
   away. Everything worked before that day is finished in the old system, except the open hours of step 6.
2. Export the shifts from that day on, and the chefs on them. Try, solve, import.
3. Until the cut-over the old system stays in charge: people plan there. Export and import again every working day.
   Only what changed is changed here.
4. Compare every working day. Go on when there were ten working days in a row without a difference you cannot explain.
   Otherwise choose a later date.
5. On the cut-over date: a last export, import and comparison. From then on nobody books in the old system any more.
6. Import the hours that were worked before the cut-over but are not approved, billed or paid there.

## Before you start

- **Check the clock.** The import saves real Dutch time. Screens that still show the time of the server show such a
  shift one hour early in winter and two in summer. Import one shift, open it on its page and in the portal of the
  client. The times must be the ones in your file. If not, undo that import (see below) and wait until the screens are
  right.
- **Clients and chefs must be here already.** The import never adds one.
- **Make a backup**, and see that it worked: `workers/README.md`, "Backup".
- **Tell chefs and clients** that they will see their coming shifts in the portal. They see them right after the import.
- **Keep the files outside the repository**, for example in a folder `~/overstap`. They are full of names and the
  repository is public. Delete them when the move is finished, also from Downloads and the bin.
- You need this repository with `npm ci` done, and a login at Vercel (`npx vercel login`).

## The files

Make them in Excel or Numbers from the export of the old system, and save each as CSV. The first row holds the names of
the columns, spelled as below. The order does not matter. Every column must be there, also when it is empty. A `;`, a
comma or a tab between the cells is all fine, and so is the way a Dutch Excel writes a date: `31-1-2027`. A date with
slashes is refused, because an English Excel puts the month first.

**`diensten.csv`: one row per shift**, from the cut-over date on. Leave out cancelled shifts.

```csv
dienst;klantnummer;klant;datum;van;tot;functie;aantal;klanttarief;cheftarief;stad;locatie
5001;101;Hotel De Blauwe Reiger;2027-01-11;08:00;16:30;Sous-chef;2;45,50;28,00;Voorbeeldstad;Achteringang
5002;101;Hotel De Blauwe Reiger;2027-01-11;22:00;06:00;Keukenhulp;1;32,00;19,50;;
```

**`chefs.csv`: one row per chef per shift.** Only chefs who are confirmed.

```csv
dienst;chefnummer;chef;cheftarief
5001;901;Noor Testman;
5001;902;Emile Proefstuk;29,50
5002;903;Sam Voorbeeld;
```

**`uren.csv`: one row per chef per worked shift.** For the import: the hours from before the cut-over that are not
finished in the old system.

```csv
dienst;klantnummer;klant;functie;chefnummer;chef;datum;van;tot;pauze;klanttarief;cheftarief;goedgekeurd;gefactureerd;betaald
4901;101;Hotel De Blauwe Reiger;Sous-chef;901;Noor Testman;2026-12-14;08:00;16:30;30;45,50;28,00;nee;nee;nee
```

| Column | What goes in |
|---|---|
| `dienst` | The number of the shift in the old system. This is how a shift is recognised the next time, so it must always be the same |
| `klantnummer`, `chefnummer` | The number in the old system. May be empty, then only the name counts |
| `klant`, `chef` | The name |
| `datum` | The day the shift starts: `2027-01-31` or `31-1-2027` |
| `van`, `tot` | Dutch time, `08:00`. An end that is not later than the start is on the next day |
| `functie` | The role as it is called here, such as `Sous-chef`. A role we do not have is reported, with the list of the ones we do |
| `aantal` | How many chefs the client asked for |
| `klanttarief`, `cheftarief` | Euros per hour without VAT, `45,50`. Empty means: not known. In `chefs.csv` only when this chef has another rate than the shift |
| `stad`, `locatie` | Empty: taken from the client here |
| `pauze` | Minutes. No break is `0`, never empty |
| `goedgekeurd`, `gefactureerd`, `betaald` | `ja` or `nee`: what the old system already did with these hours |

In the night the clock goes back, 02:00 to 03:00 comes twice. Write `02:30z` for the first one (summer time) and
`02:30w` for the second (winter time). In the night it goes forward that hour does not exist, and the row is reported.

## Importing

Open a terminal in the folder of the repository. First practise on the test database, with the made-up files. Your real
files do not belong there. Without `scripts/with-prod-env.sh` the script opens the database in your `.env.local`, prints
its name as the first line, and refuses production:

```bash
npx tsx scripts/import-old-shifts.ts --cutover=2027-01-11 \
  --shifts=tests/fixtures/old-system/diensten.csv --chefs=tests/fixtures/old-system/chefs.csv
```

It will say that it does not know these clients and chefs. Add them there on the screen, and it goes through. After
January 2027 the dates in the files have to be moved too.

The real one, first as a trial:

```bash
scripts/with-prod-env.sh scripts/import-old-shifts.ts --cutover=2027-01-11 \
  --shifts=~/overstap/diensten.csv --chefs=~/overstap/chefs.csv
```

Read what it says. Solve what you can and try again. Then the same line with `--execute` behind it. The first thing it
prints is the name of the import (`oud-…`). Write it down: with that name you can undo it, also when it broke off
halfway. After a break you can just run it again: what is in stays in, and the rest follows.

The hours, on or after the cut-over date, first without and then with `--execute`:

```bash
scripts/with-prod-env.sh scripts/import-old-shifts.ts --cutover=2027-01-11 --hours=~/overstap/uren.csv
```

From then on these hours belong here. Nobody may approve, bill or pay them in the old system any more: that system does
not know they came over, so they would be paid twice.

The script does not start without the cut-over date. Always give the same one. A shift before that day is refused, so
that no day is paid by both systems.

### Reading the outcome

Every row of your files gets one line, with the row number as Excel shows it.

| Word | Meaning |
|---|---|
| `nieuw` | Added here |
| `gewijzigd` | Was here. Behind it: the old value → the new one |
| `al goed` | Nothing to do |
| `OVERGESLAGEN` | Not imported, with the reason. The other rows went on |

Below that come the names to look at:

- **"Gevonden op naam"**: found on the name, not on a number. Read this list once, line by line. With `--execute` the
  number is kept with that client or chef, and from then on the number decides. A wrong one is not shown again, so do
  not skip this list.
- **"Voor een mens"**: not found, or more than one could be meant. Those rows are skipped.

The script ends with 0 when everything went well, 1 when rows were skipped and 2 when it could not start. `echo $?`
right after it shows that number.

### Solving a skipped row

| Reason | What to do |
|---|---|
| Not found, or fits more than one | Write the name in the file exactly as it stands here. Two with the same name: put the code from the address of their page here in the name column |
| One old number, several clients here | Write the exact name of the right one, and leave `klantnummer` empty |
| Several old numbers, one client here | The same: the exact name, and `klantnummer` empty |
| The number belongs to one, the name fits another | Look who it is. The name is right: write it exactly and leave the number empty. Was the number linked wrongly: undo the import that did it, or ask a developer to correct it |
| The chef is somewhere else at that time | Look in both systems which of the two is right |
| The shift itself was skipped | Solve that row first, then the chef comes along |
| Confirmed here with another rate | Somebody put this chef on the shift here. Make the rate the same in both systems |
| Already enough chefs | It names who is on the shift. Usually a chef was replaced in the old system: see "What stays by hand" |
| Changed on both sides | Somebody changed the same thing here. Choose, and make both systems the same |
| Such a shift stands here without an old number | Somebody typed it in here. Take the row out of the file, or cancel the one here |
| Already started or over | Not a future shift any more. Open hours go in `uren.csv` |
| Already approved, billed or paid | Right for days before the cut-over: that stays in the old system. For later days: find out which system pays. "LET OP" means that the hours stand here too: void those here (Uren → the hours → vervallen) |

What the office changed here itself stays, as long as the old system did not change the same thing.

### What imported hours become

They come in as "Wacht op klant": handed in, not approved. The client signs them in the portal and the office approves
them, like all hours. Hours without a rate cannot be approved: fill in the rate first.

Nobody gets a message about them, also not later: the reminder for clients and the count of late clients on the
dashboard leave them out. So ask the clients yourself, and follow the list Uren → Wacht op klant until it is empty.

## Comparing

After an import, for the days from the cut-over date on, with the same files:

```bash
scripts/with-prod-env.sh scripts/compare-old-system.ts \
  --shifts=~/overstap/diensten.csv --chefs=~/overstap/chefs.csv \
  --from=2027-01-11 --to=2027-01-24 --out=~/overstap/aantallen.csv
```

Per day you see shifts, asked places, chefs and hours of both systems, and below that every difference by name. A shift
counts on the day it starts, in Dutch time. Hours are the planned hours of the chefs on it, breaks included.

- What is on the screen has names in it. It is for the office. Do not send it on.
- The file behind `--out` has only counts. That one may be shared.
- It ends with 0 when all days are the same, 1 when there is a difference, 2 when it could not start.

To compare worked hours, add `--hours=~/overstap/uren.csv`. Then the worked hours count on both sides, without breaks,
and the shifts of those hours must be in `diensten.csv` too. Hours that were finished in the old system do not stand
here, so they show up as a difference.

## Undoing an import

```bash
scripts/with-prod-env.sh scripts/import-old-shifts.ts --undo=oud-20270104091500000
```

This too shows first and does it with `--execute`. Nobody gets a message. Do not cancel imported shifts through the
screens to undo an import: that mails the chefs and the client.

- It removes the shifts, chefs on shifts and hours this import added, and the old numbers it kept with clients and
  chefs.
- What somebody worked on since stays, for example hours a client signed or a shift the office changed. It is named, for
  you to look at.
- What stood here already and was changed by this import is listed with the old value. Put that back yourself.
- Several imports: undo the newest first. When you undo them all, their changes are gone too.

Which rows belong to an import stands in the database. Every row it added is in `external_refs` with
`provider = 'shiftmanager'` and the name of the import in `meta_json`, and every row it added or changed is in
`audit_log`:

```sql
select entity_type, external_id, entity_id from external_refs where meta_json->>'run' = 'oud-…';
select action, resource_id, before, after from audit_log where after->>'run' = 'oud-…';
```

## What stays by hand

- **A shift that was cancelled in the old system, or a chef who was taken off.** The import only sees what is in the
  file, so both stay here. The comparison names them. Before the cut-over the quiet way is to undo all imports and
  import again. Cancelling on the screen works too, but it mails the chef and the client.
- **A shift that moved to another client**, and changes to a shift that already started.
- **A chef who said yes but is not confirmed** in the old system: leave him out, and propose the shift here.
- **Papers and blocked chefs.** The import takes over what was agreed. It does not check whether the papers of a chef
  are valid, or whether the client blocked him. Look at the page of the chef and the page of the client.
- **Clients and chefs who are missing here**: add them on the screen first.
- **Invoices and payments of days before the cut-over.** They stay in the old system, and the old system must stay
  readable for as long as the law asks you to keep those records.
