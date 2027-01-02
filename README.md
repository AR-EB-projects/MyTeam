# MyTeam

Bulgarian-language sports club management app built with Next.js, React,
TypeScript, Prisma, and PostgreSQL.

See [How we ship MyTeam](docs/how-we-ship.md) for the steps from a pull request to the
live site, and for what to do if something goes wrong.

## Frontend modules

- `src/app/(site)/` contains the public website: pages, shared layout, SEO
  data and the demo form in `_site/`. Company and contact details live in
  `_site/config.ts`.
- `src/app/admin/members/_components/` contains attendance, reporting, member
  details, imports, and confirmation dialogs in separate modules. Training
  editor steps have separate components for dates, times, capacity, venues,
  and notes. Day details delegate match viewing/editing and limited-place
  registrations to separate components.
  `members-page-components.tsx` preserves existing exports for compatibility;
  prefer direct imports from component, `_types/`, and `_utils/` modules.
- `src/app/admin/members/_hooks/` owns feature state for member management,
  notifications, coach groups, birthdays, and training forms. `_actions/`
  contains client-side scheduling, attendance, match, field, note, and reminder operations
  with explicit inputs. The members page coordinates club selection,
  permissions, filters, shared refreshes, and dialog composition.
- `src/app/admin/training-plans/[planId]/_components/` contains tactical visuals
  and selected-item controls. Equipment definitions and drawing geometry live
  in `_utils/`; the page owns editor state, pointer interactions, and saving.

- `src/app/member/[cardCode]/_components/` contains member dialogs and shared icons.
  Display helpers and printable receipt generation live in `_utils/`, with
  shared shapes in `_types/`. The page retains payment operations, permissions,
  live updates, and shared state. Training day details separate session-based
  attendance, legacy attendance/registration, and match details.
- `src/app/admin/players/_components/` contains demo and coach notification
  panels, each owning its selection, sending state, and requests. The page
  retains club loading, filtering, navigation, and visit-notification settings.
- The members page’s **Активирани известия** dialog lists player device counts.
  Admins can also select **Треньори** for coach-group device counts in the current
  club, with the same search, filters, and manual refresh. The coach-count API
  requires the admin role and counts only active subscriptions linked to that
  club’s coach groups; club-wide admin subscriptions are excluded.
- `src/app/admin/discounts/` separates partner and club editors into
  `_components/` and `_hooks/`, with shared types in `_types/`.
  Partners support an optional phone number and custom call/shop button labels.
  Member call buttons use `tel:` links and appear only when a phone is saved;
  blank labels default to „Обади се“ and „Пазарувай онлайн“.

- `src/components/push/usePushSubscription.ts` owns subscription state and
  operations. `PushNotificationsPanel.tsx` renders status and controls;
  `IPhonePushGuide.tsx` renders installation instructions. Browser helpers and
  diagnostic reporting live under `src/lib/push/`.
- The member card records an active push subscription for the player in browser
  storage. When a member opens the card again, MyTeam can save a replacement
  subscription if notification permission is still granted. Recovery requires
  browser storage and Web Locks. If a check fails, the member can retry it.

Page stylesheets remain at their original locations to preserve the CSS cascade.

Team deletion requires an administrator's current sign-in password in the
confirmation dialog. `DELETE /api/admin/teams/[id]` requires a JSON
`{ "password": "..." }` body and verifies the account's current admin role and
password before deleting records or images. Password matching follows sign-in
and does not depend on a potentially stale session account ID. Coach passwords
are rejected. The environment password is accepted only while no user accounts
exist, matching sign-in.


### Google Sheets player import

The admin import recognizes an optional `Телефон на родител` column (also
`Телефон родител`, `Родителски телефон`, `parent phone`, `parent_phone`, or
`parentPhone`) and stores it in the existing `Player.parentPhone` field.
Phone cells must be text to preserve leading zeroes. Invalid nonempty phone
values stop the import before writes.

Existing players are matched within the selected club by case-insensitive full
name and exact birth date (including an empty date). Multiple matches require
manual resolution. Matches retain their cards, fees, memberships, and other data;
only empty parent-phone fields are filled. Missing incoming phones never clear
stored phones. Conflicting numbers retain the stored value and create a persistent
admin-inbox message identifying the player and both numbers. Formatting differences
and Bulgarian local/international prefixes compare equally. Identical repeated
conflicts reuse their notification. Imports lock the club row per player transaction
to serialize concurrent imports; phone updates also compare the previous value.
The API reports matched players separately in `matched`; they are not new creations
or failed/skipped rows. The existing dialog displays creation and skip totals only.
This behavior applies to the Google Sheets import, not the standalone CSV script.

The import preview distinguishes an unrecognized parent-phone column from empty
phone cells, lists the first-row headers when no column matches, and reports the
recognized header and populated-phone count when found. Header matching ignores
case, repeated whitespace, line breaks, and a trailing colon. The importer currently
reads the first worksheet, columns A–Z, with headers expected in row 1.

### Competition signup

For events of type `competition` (Състезание), coaches can choose unrestricted attendance or signup with 1–200 places. Limited competitions start with no confirmed participants. Active members in the event’s club and team can join, enter a FIFO waiting list when full, or cancel. A confirmed cancellation promotes the first waiting member; rejoining goes to the back of the queue. The coach roster distinguishes confirmed, waiting and unregistered members.

Reservations use a match row lock, a unique match/player constraint and sequence ordering. Capacity edits reconcile the queue and attendance in the same transaction; removing the limit clears reservations and restores unrestricted attendance. Moving the event to another team removes ineligible reservations. Match/player deletion cascades to reservation records. Existing events keep unrestricted attendance.

Competition signup announcements, promotion, demotion, team-change removal and event cancellation use separate member notification types. Coaches receive signup/cancellation notifications scoped to the event’s coach group. Notifications and existing member/attendance SSE events run after a successful write; retries do not duplicate signup notifications. Apply migration `20261204120000_competition_registrations` before running the new application version.

В пълния списък „Задължения към клуба“ търсенето по име може да се комбинира с филтри по треньор и негова персонализирана група. Показват се треньорите и групите със състезатели в списъка със задължения. Групата е недостъпна без избран треньор и се изчиства при смяна на треньора.

Бутонът „По треньори и групи“ отваря отделен изглед на задълженията: само един треньор може да е разгънат, а няколко негови персонализирани групи могат да останат отворени. Състезателите без треньор или група са в отделни секции; състезател с няколко назначения се показва във всяка съответна секция.

В профила на състезателя събитията за един ден имат отделни раздели с вид, час и име. Разделите използват цветовете от треньорския график; тренировките и събитията се отварят поотделно.


Paused months (`PaymentWaiver`) exclude athletes from automatic training roster
creation, inferred attendance, and attendance totals for sessions in those months.
Existing default roster rows are filtered when attendance is read, so adding a pause
also applies to already scheduled trainings. Explicitly recorded attendance and
charged check-ins remain intact. Removing a pause restores eligibility without
changing group membership or deleting attendance history.

При пауза записванията за предстоящи състезания през избраните месеци се отменят и първият чакащ състезател заема освободеното място. Премахването на пауза позволява ново записване, без автоматично възстановяване на старото място в опашката.
