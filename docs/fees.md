# Monthly fees

Fee settings remain in the members page's **Месечна такса** modal. Admins and coaches retain the existing fee-setting permissions.

## Price resolution

Online checkout and both manual-payment endpoints use `resolveMemberFee`:

1. An explicit fee exemption sets the fee to zero.
2. A positive `Player.paymentAmount` is a personal override.
3. Otherwise, a valid `Player.billingCoachGroupId` selects a member's group's current fee.
4. Without a selection, a single group or multiple groups with the same effective fee supply the price. Different effective fees require a billing-group choice.
5. A blank group fee inherits `Club.defaultPaymentAmount`; members without groups use that default directly.

The player editor shows the effective fee and the club default. Enter `0` and save to exempt the player until the fee changes. Select **Използвай групова / клубна такса** to restore the inherited fee. Existing players who inherit their fee continue to use the group or club fee.

A recorded zero fee appears as **Освободен от такса** in the monthly and yearly reports. The calculator excludes the record from revenue. A player with an explicit fee exemption is also excluded from outstanding fees. Manual recording accepts zero. Online checkout requires a positive amount. Pauses use separate settings.

Changing fees applies the current price to all periods included in a new payment, including older unpaid months. Existing payment logs are never repriced. Group selections follow future changes to that group's fee and are stored independently of personal overrides.

## Editing and conflicts

The **Месечна такса** settings show club and group fees, personal fees, exemptions, and billing-group choices. Use the player editor to set an exemption. Personal amounts change only through explicit edits. New members and imports default to personal zero instead of copying the club default.

The bulk coach-group membership modal loads a fee/membership snapshot in one request when opened. Selecting or deselecting a player computes the resulting fee in the browser and immediately shows any required billing-group choice in that same modal. Personal fees are explicitly marked as preserved. No checkbox change makes a server request. Save remains disabled until local conflicts are resolved, then sends assignments and billing choices together with the snapshot revision. The backend revalidates everything. A rejected save displays instructions and refreshes the snapshot; it no longer automatically opens a different modal. A manual fee-review button handles conflicts elsewhere in the club.

Fee changes, membership assignments, and group deletion check the effective fee.
If there is a conflict, make the required choices before the transaction can
write changes. Deleting a selected group clears its selection. If remaining
groups conflict, resolve their choices in the same dialog before deletion.
Removing a personal fee also requires a choice if the groups conflict. Remove
existing group memberships before moving a member to another club.

**Delete a coach group**

A coach group with training groups cannot be deleted. The API returns `409`
and the database foreign key uses `NO ACTION`. In **Групи за треньори**, an
administrator can move each training group to another coach group or to the club
level. A coach who tries to delete a coach group with training groups gets a
message to ask an administrator. A club delete still removes all its groups.

- If another request adds a training group during the delete, the foreign key
  `club_custom_training_groups_coach_group_id_fkey` blocks the delete. The API
  returns `409` and asks the user to reopen the dialog and try again.
- For other foreign key errors or concurrent changes, the API returns `409`
  with a general retry message. This includes deadlocks and serialization
  failures. The server logs each foreign key error.
- The fee window uses the same responses for `PATCH /payment-amount` with
  `deleteGroupId`. The route checks the request origin and club access. The fee
  window has no move list. If training groups block the delete, the message tells
  an administrator to close the window and move them in **Групи за треньори**.

**Move a training group**

The move changes only `coach_group_id`. Players, training sessions, attendance,
and matches stay with the training group. Players keep their coach-group
memberships. Coaches in the target coach group get access to the training group,
its training sessions, and its attendance history. Coaches in the former coach
group lose that access.

The move route checks the administrator role, the request origin, and club access.
The request sends `fromCoachGroupId` to identify the coach group in the panel.
A repeat move to the same target succeeds without a change. After a successful
move, the page reloads the training groups.

Other open members pages of the club get the change through server-sent events
(`src/lib/trainingGroupEvents.ts` and
`GET /api/admin/clubs/[id]/training-groups/events`). The server publishes an
event after a real move and after a saved coach group delete, also from the fee
window. A repeat move without a change does not publish. The page then loads the
coach groups, the training groups, and the members list again. If the
**Групи за треньори** dialog is open, the dialog keeps its list and shows
"Има промени в групите." with an **Обнови** button. The page loads the changes
when the user selects the button or closes the dialog. **Обнови** also closes an
open move list, because it can show training groups that another user moved.
The user's own move or delete in the dialog also sends an event. For 3 seconds
after such a change starts or ends, the page loads the lists without the notice.
A change of club clears the notice. After a lost connection, the page loads the
lists one time.
The page loads the lists in the background: it shows no skeleton, and it keeps
the current lists until the new data arrives or if the load fails. A new live
update aborts an earlier live update. A late response does not replace a newer
response, and a response for another club or coach-group view is ignored
(`src/lib/requestGate.ts`). This applies to the coach groups, the training
groups, and the members list. A newer load that fails or is aborted does not block
an earlier response. A load that a user action waits for is never aborted, and
its caller still gets its data.

- If another administrator moved the training group first, the API returns
  `409` with `code: "already_moved"`. If the group was deleted, the API returns
  `404` with `code: "training_group_missing"`. In both cases, the panel removes
  the row, reloads the lists, and shows the message.
- If the target coach group is missing, the API returns `404` with
  `code: "target_missing"`. If it is deleted during the move, the API can return
  `409` with the same code. The panel clears the choice, reloads the coach
  groups, and asks the administrator to select a different group.

The fee service locks the club row and uses a serializable transaction. Modal saves include a revision of the settings they loaded; stale saves are rejected with instructions to reopen the modal. Bulk assignments are atomic rather than sequential per-player saves.

## Checkout snapshots

New IRISPay checkouts store `quotedPaidDates` as the exact ISO date list alongside the existing total/currency. Confirmation allocates the stored total over that list, including gaps caused by waived/already-paid months. Current fee settings are not consulted during confirmation. Link reuse also compares exact quoted dates.

Pre-existing checkout rows have no exact date snapshot and retain their legacy range interpretation. Their amounts and links are unchanged. The old data cannot reliably reconstruct a lost non-contiguous quote; such legacy cases may still require reconciliation. No historical snapshot is invented from today's waivers.

The member payment dialog opens the full `paymentLink` (`paybyclick.irispay.bg/backend/pay/...`). It does not open `shortPaymentLink`. In December 2026, after the IRISPay merchant key change, short links on `pay.irispay.bg` returned `403 Forbidden`, but full links worked. The API still requests, stores, and returns `shortPaymentLink`.

## Rollout

Apply `20261121120000_player_fee_exemptions` before serving the updated application. It adds the exemption flag with a default of false. It also excludes zero-fee records from new calculator entries and backfills. The calculator hides existing revenue entries linked to zero payments. It keeps the entries and payment records in the database.

Migration: `20261016160000_coach_group_fees`.

- Adds nullable group amounts, a nullable player billing-group reference, and exact checkout dates.
- Backs up player amounts matching their own club default in `player_fee_migration_backup`, then sets those matching amounts to zero. Different amounts are preserved. A deliberate personal fee equal to the club default becomes inherited pricing under the agreed migration rule.
- Does not modify payment logs or existing checkout amounts.

Apply the migration as part of a coordinated release before serving the new application. Avoid fee edits/member creation between data cleanup and application rollout: the old application still copies defaults into personal amounts. This implementation does not apply migrations to the connected database or deploy the application.

## Verification

Application tests cover hierarchy, group conflicts and choices, stale edits, preserving personal fees, migration behavior in an isolated PostgreSQL-compatible database, and online confirmation across a waived gap. A sample-data browser preview verifies conflict selection, Save gating, and editing/removing personal overrides. It does not charge a provider or access the connected database.
