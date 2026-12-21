# Problem reports

Players, coaches, and admins can send a problem or a suggestion from the app.
The MyTeam team reads the reports on the admin page `/admin/bug-reports`.
The team can send a report back to the club when the club must do the work,
for example a payment or the data of a player.

## Send a report

- **Players:** use **Сигнал** on the member page `/member/[cardCode]`.
  The server finds the player, the club, and the player name from the active card.
- **Coaches and admins:** use **Сигнал** on the club page `/admin/members`.
  The report keeps the club and the coach group of the page.
  These values only tell where the report came from. They do not give access.
- **Admins on `/admin/bug-reports`:** use **Нов сигнал**. The form has an optional club search field.
  It lists every club (`GET /api/admin/bug-reports/clubs?all=1`). A report with a club can later
  get the status `club_issue`, so the club sees it. A report without a club stays internal.

A report has a kind (`problem` or `suggestion`), a topic, a description of
10 to 2000 characters, and up to 3 images (JPEG, PNG, or WebP, up to 9 MB each).
A player can send 5 reports in one hour. All coaches use one shared login, so the limit for coaches
counts each club page and each group page on its own (5 in one hour for each). Platform admins have no limit.
The server counts once before the image upload. It then locks the limit scope (`pg_advisory_xact_lock`),
counts again, and saves the report in one short transaction. Parallel reports cannot go over the limit.
The server also keeps the page URL, the screen size, and the browser data.
`POST /api/bug-reports` accepts the form. `src/lib/bugReports.ts` validates it.

## Admin page

Only platform admins can open `/admin/bug-reports` (`requirePlatformAdmin`).
Coaches cannot open it.

- The list shows 10 reports on each page. Filters: status, kind, topic, reporter,
  priority, club, and a date range. Sort: newest first or priority.
  Each filter shows the number of reports for each option.
- The detail dialog changes the status, the priority, the internal note
  (`adminNote`), and the message to the club (`clubMessage`).
  It sends only the fields that the admin changed. A saved note does not write back the status.
- When the admin changes the status, the dialog also sends `expectedStatus` (the status that it showed).
  When another person changed the status first, for example the club pressed **Готово**,
  the server returns 409 and changes nothing. The admin closes the report and opens it again.
- The page updates live through `GET /api/admin/bug-reports/events` (see Live Updates in `AGENTS.md`).

| Status | Label | Meaning |
| --- | --- | --- |
| `new` | Нов | Nobody has read the report. |
| `in_progress` | В работа | The team works on the report. |
| `club_issue` | За клуба | The club must do the work. The club sees the report. |
| `resolved` | Решен | The work is complete. |
| `wont_fix` | Отхвърлен | The team does not change anything. |

## Push for new reports

Platform admins also have a report bell on `/admin/players` and `/admin/bug-reports`.
It shows the 10 latest reports across all clubs, with the sender role, child name or coach
group when recorded, club, and a description preview of up to 160 characters followed by
an ellipsis when truncated. Member submissions are labeled **Родител / състезател**:
the card identifies the child, not whether the parent or child submitted it.
Selecting an item opens the existing report details dialog. **Всички сигнали** opens the full list.
The badge counts reports with status `new`; opening the bell does not change a report's status.
Updates use SSE, sharing the reports page's existing stream. An open bell keeps its list
stable and offers **Обнови списъка** when its contents change. Browser push payloads stay unchanged.

Platform admins can get a push on a device for each new report.
On `/admin/players`, press **Включи известия за сигнали**. Press it again to turn it off on that device.

- The devices are in `platform_admin_push_subscriptions`. They are not bound to a club,
  so they do not use `admin_push_subscriptions`.
- `GET`, `POST`, and `DELETE /api/admin/bug-reports/push-subscription` read, turn on, and turn off
  the push for one device. Only platform admins can use them. `POST` and `DELETE` check `hasTrustedOrigin`.
  `POST` accepts only an HTTPS endpoint.
- `POST /api/bug-reports` sends the push with `after()`, so a slow push service does not delay the reporter.
  A failed push does not change the saved report. Reports that an admin adds send no push.
- The push contains the kind, the reporter type, the club, the group, and the topic.
  It does not contain the description or the player name. A tap opens `/admin/bug-reports`.
- A device that the push service removed (410, or 404 after one day) is turned off.
- Turning the push off keeps the browser subscription, because club and member push use it too.

## Push when a report is resolved

When the status of a report changes to `resolved`, the person who sent it gets a push.
`notifyReporterOfResolvedBugReport` in `src/lib/bugReportPush.ts` sends it with `after()`.

- **Who resolved it:** the push names the club („Клубът „…“ реши сигнала…“) when the club pressed
  done in „Сигнали от екипа“. It names the MyTeam team („Екипът на MyTeam реши сигнала…“) when a platform admin
  set the status on `/admin/bug-reports`.
- **Text:** the title is „Сигналът ви е решен“, or „Предложението ви е изпълнено“ for a suggestion.
  The body gives the date of the report (Sofia time) and the topic. It does not contain the description.
- **Player:** the push goes to the devices of the player (`sendPushToMember`) and to the player's notification list
  (type `bug_report_resolved`). A tap opens `/member/<cardCode>`.
- **Coach:** the push goes to the devices of the coach group of the report, or of the club when the report has no group
  (`sendPushToClubAdmins`). It is also saved in the club notification list. A tap opens `/admin/members` for that scope.
- **No push:** for reports that an admin added, for a coach report without a club, and when the report is
  not `resolved` any more when the push runs.
- **One push only:** `updateBugReport` changes the status with a conditional update (`status <> 'resolved'`) in a transaction.
  Only the save that changes the status gets `resolvedNow`. Two admins who save at the same time send one push.
  A note on a resolved report sends no push. A club gets `changed: false` for a second press.
  A report that opens again and is resolved again sends a new push.
- Other statuses, for example `wont_fix`, send no push.

## Club view: „Сигнали от екипа“

Coaches and admins see the **Сигнали от екипа** button on the club page.
The button shows the number of active reports.
When an admin saves a change to **За клуба**, an unread notification appears
on the assigned club or coach group page. For a player report, the notification appears
on the club-level page. Saving the same status again keeps
the existing notification count.
The dialog has two tabs, **Активни** and **Решени**, with 10 reports on each page.

- **Scope:** a group page shows its group reports and player reports from current members
  of that group in the same club. The club-level page shows all reports that have no group,
  including player reports. Each page uses the same saved status for a player report.
- **Active:** the reports with the status `club_issue`.
- **Resolved:** the reports with the status `resolved` that the club marked as done
  (`clubResolvedAt` has a value).
- **Visible fields:** the kind, the topic, the description, the images, the reporter,
  the group, the dates, and `clubMessage`.
  The club does not see `adminNote`, the page URL, the screen size, or the browser data.

### Mark a report as done

The club presses **Готово**, then **Потвърди**. The server sets the status to
`resolved` and sets `clubResolvedAt`. The admin page then shows **Решен от клуба**.

- The update checks the scope and the status `club_issue` in one statement.
  When two coaches press the button at the same time, only one change occurs.
- A second press on a report that is already done returns the report and changes nothing.
- When the team moved the report away from `club_issue`, the server returns 409.
- When the team sets a status other than `resolved`, the server clears `clubResolvedAt`.
  When the team sets `club_issue` again, the report is active for the club again.

### Live updates

The club page opens one stream: `GET /api/admin/clubs/[id]/bug-reports/events?coachGroupId=`.
It has the same access rules as the list. An update to a shared player report refreshes the club page and the player’s current group pages.
An admin change and a club **Готово** publish the event (`publishBugReportChanged` with the scope of the report).
A new report does not, because a new report is not for the club yet.

- The count on the button updates at once.
- In the open dialog, the list does not change under the user. A notice „Има промени в сигналите.“
  with **Обнови** loads the list again. An empty list or an error loads at once.
- A press of **Готово** in the same dialog does not show the notice.

### API

All routes check the session (`admin` or `coach` role), the club, and that the
coach group belongs to the club. A group of another club returns 404.

- `GET /api/admin/clubs/[id]/bug-reports?view=count&coachGroupId=` returns `{ counts }`.
- `GET /api/admin/clubs/[id]/bug-reports?view=active|resolved&page=&coachGroupId=`
  returns `{ items, counts, page, pageSize }`. A bad `page` value gives page 1.
- `PATCH /api/admin/clubs/[id]/bug-reports/[reportId]` with `{ "done": true, "coachGroupId": … }`
  marks the report as done. The route checks `hasTrustedOrigin`.

The club logic is in `src/lib/clubBugReports.ts`. The admin logic is in `src/lib/bugReportAdmin.ts`.

## Limits

- Coach logins are not bound to one club. A coach can open the reports of each club page
  that the coach can open. This is the same rule as the other club pages.

## Delivery outside production

Text reports can save in the local database. A report with images gives HTTP 503 and keeps the selected images in the form. External image cleanup and Web Push are suppressed. Authorized local subscription reads and deletions remain available.
