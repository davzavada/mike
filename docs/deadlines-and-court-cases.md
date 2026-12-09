# Deadlines and court cases

A project can carry deadlines and follow court cases in infoSoud. Both show
on the project's start page, on the **Deadlines** page across all projects of
the workspace, and as a flag beside the project in the sidebar and beside a
folder in the project's file explorer.

## Deadlines

A deadline belongs to a project and, optionally, to one of its folders. It has
a name, a date, an optional time and a note. Anyone who can edit the project
can add, change, complete and delete its deadlines; a viewer reads them.

The flag is coloured by the next open deadline:

| Next deadline | Flag |
| --- | --- |
| overdue, today, or within 3 days | red |
| within 7 days | amber |
| later | grey outline |

A completed deadline leaves the lists and the flag. Dates are calendar days
compared in the reader's time zone.

## Court cases

**Connect court case** asks for the spisová značka (for example
`16 C 220/2020`) and the court, and looks the case up in
[infoSoud](https://infosoud.gov.cz) before saving it. A case that infoSoud does
not have at that court is refused.

infoSoud covers okresní, krajské and vrchní soudy and the Nejvyšší soud. It
has no cases of the Nejvyšší správní soud or the Ústavní soud and no
insolvency proceedings, and it publishes neither parties nor decision texts.

For a connected case Mike stores the state of the case and its dated events
(the "Průběh řízení"). From them it:

- marks events read since the reader last opened the case as **new**, per
  person, and shows a blue dot beside the project;
- writes every hearing ahead (`Nařízení jednání`) into the project's deadlines
  as a **hearing**, moves it when the court moves it, and removes it when the
  court cancels it. A hearing's name and date cannot be edited; its note can;
- follows the case to the next court: when an event names the značka under
  which a higher court deals with an appeal, that case is connected to the same
  project and listed under the first one.

Disconnecting a case removes its hearings and the cases followed from it.

### What infoSoud cannot tell

infoSoud does not record when a decision was delivered to a party, so a
deadline that runs from delivery (an appeal, a dovolání) cannot be derived
from it. Add such a deadline by hand; the case dialog has an **Add deadline**
link for it.

### Refresh schedule

The worker checks every 30 minutes for cases due for a read. A case is due
when it has never been read, or when it was last read more than 20 hours ago
and it is after 05:00 in Prague. Each due case becomes one `court_case.refresh`
job, so a case is read about once a day, in the morning. **Check now** in the
case dialog reads it at once.

Requests to infoSoud go out one at a time, 250 ms apart. The API is public and
undocumented and states no limit. A read that fails leaves the stored events as
they were and records the reason on the case; a case infoSoud no longer has is
shown with what it last reported.

## Data

Migration `20261209_04_deadlines_court_cases.sql` adds three tables, all
behind row-level security and reachable only through the backend:

- `project_deadlines`: one row per deadline or hearing;
- `project_court_cases`: one row per followed case, with its events as JSON;
- `project_court_case_reads`: when each person last opened each case.

Deleting a project deletes its rows in all three.

## API

| Method and path | Purpose |
| --- | --- |
| `GET /deadlines?project_id=&workspace=&include_completed=1` | Open deadlines the caller can read |
| `POST /deadlines` | Add a deadline |
| `PATCH /deadlines/:id` | Change or complete one (`completed: true`) |
| `DELETE /deadlines/:id` | Delete one |
| `GET /court-cases?project_id=&workspace=` | Followed cases with events |
| `GET /court-cases/courts` | Courts a case can be connected at |
| `POST /court-cases` | Connect a case (`project_id`, `case_number`, `court`, `folder_id`) |
| `POST /court-cases/:id/refresh` | Read the case from infoSoud now |
| `POST /court-cases/:id/seen` | Record that the caller has looked at the case |
| `DELETE /court-cases/:id` | Stop following the case |

## Code

- Backend: `backend/src/modules/deadlines/` and
  `backend/src/modules/court-cases/` (`courtCases.infosoud.ts` is the infoSoud
  client, `courtCases.tracking.ts` the storage, diff and refresh job).
- Frontend: `frontend/src/app/components/deadlines/`,
  `frontend/src/app/lib/docketStore.ts` (one shared read of both lists) and
  `frontend/src/app/lib/deadlineUrgency.ts`.
