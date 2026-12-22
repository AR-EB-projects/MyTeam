import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TrainingScheduleSuccessDialog } from "../_components/TrainingScheduleSuccessDialog";
import { afterEach, expect, it, vi } from "vitest";
import { createTrainingScheduleActions } from "./createTrainingScheduleActions";

const date = "2026-12-22";
const originalMessage = "Промените по графика са изпратени успешно.";
const unknownMessage = "Графикът е запазен. Резултатът за известията е неизвестен.";

function setup(mode: "teamGroup" | "trainingGroup" | "customGroup" | "schedule2" | "coachGroup", deliveryDisabled: boolean, dates = [date]) {
  const message = vi.fn();
  const blocked = vi.fn();
  const error = vi.fn();
  const noOp = vi.fn();
  const close = vi.fn();
  const successOpen = vi.fn();
  const options = {
    todayIsoDate: date, deliveryDisabled, clubId: "synthetic", coachGroupId: "", selectedTeamGroup: 2015,
    secondReminderEnabled: false, thirdReminderEnabled: false,
    fetchTrainingAttendance: noOp, fetchTrainingWeekSessions: noOp,
    selectedTeamGroupLinkedTrainingGroups: [],
    trainingAttendanceState: { trainingAttendanceDate: date },
    trainingGroups: {
      selectedTrainingGroupId: "group", loadTrainingScheduleGroups: vi.fn(async () => []),
      loadCustomTrainingGroups: noOp,
    },
    trainingDaysForm: {
      trainingDaysEditorSaving: false, trainingFieldBulkApplying: false,
      trainingDaysEditorMode: mode === "schedule2" ? "customGroup" : mode, trainingEditorCustomGroupId: "custom",
      schedule2TrainingGroup: mode === "schedule2" ? { id: "custom" } : null,
      normalizedTrainingDaysSelection: [date], normalizedTrainingDateTimesSelection: { [date]: "10:00" },
      trainingFieldSelections: {}, coachWizardGroupId: "coach", coachWizardVersion: "old",
      coachWizardSelection: "new", coachWizardTrainings: [], coachWizardRecurrences: [],
      setCoachWizardTrainings: noOp, setCoachWizardRecurrences: noOp, setCoachWizardVersion: noOp,
      schedulerForm: {
        trainingDates: dates, trainingTime: "10:00", reminderDay: "25", overdueDay: "1",
        reminderHour: "10", reminderMinute: "0", overdueHour: "10", overdueMinute: "0",
      },
      schedulerCalendarDateSet: new Set([date]), trainingDaysPreExistingDates: [],
      hasMissingTrainingTime: false, hasInvalidTrainingDuration: false, hasMissingTrainingField: false,
      trainingTimeMode: "all", normalizedTrainingDurationSelection: 60,
      primaryTrainingFieldSelection: { trainingFieldId: "field", trainingFieldPieceIds: [] },
      buildMergedTrainingDateTimes: () => ({ [date]: "10:00" }),
      buildMergedTrainingFieldSelections: () => ({}), trainingDateTimes: {},
      normalizedTrainingDaysInitial: [], normalizedTrainingDateTimesInitial: {},
      trainingDaysInitialDurationMinutes: 60,
      normalizedTrainingFieldSelectionsKey: "new", normalizedTrainingFieldSelectionsInitialKey: "old",
      schedulerPerDayLimited: false, schedulerLimitedMode: false, trainingDayScheduleNotes: {},
      setTrainingDaysEditorCreateOpen: noOp, setTrainingDaysEditorGroupName: noOp,
      setTrainingDaysEditorGroups: noOp, setTrainingDaysEditorOpen: close,
      setTrainingDaysEditorSaving: noOp, setTrainingDaysEditorError: error,
      setTrainingDaysSuccessMessage: message, setTrainingDaysSuccessBlocked: blocked, setTrainingDaysSuccessOpen: successOpen,
    },
  };
  const actions = createTrainingScheduleActions(options as unknown as Parameters<typeof createTrainingScheduleActions>[0]);
  return { message, blocked, error, close, successOpen, save: mode === "teamGroup" ? () => actions.executeTeamGroupTrainingDaysSave([]) : actions.saveTrainingDaysFromTrainingModal };
}

afterEach(() => vi.unstubAllGlobals());

it.each(["teamGroup", "trainingGroup", "customGroup", "schedule2", "coachGroup"] as const)("checks the save response in %s", async mode => {
  const valid = mode === "schedule2" ? { success: true } : mode === "coachGroup"
    ? { trainings: [], recurrences: [], version: "new" } : { trainingDates: [date], notifications: null };
  const expectedError = mode === "schedule2" ? "Неуспешно запазване на тренировката."
    : mode === "coachGroup" ? "Неуспешно запазване на графика."
    : "Неуспешно запазване на тренировъчните дни.";
  for (const [body, success] of [
    [JSON.stringify(valid), true],
    ['{"success":false}', false],
    ['{"success":false,"notifications":[]}', false],
    ["null", false],
    ["unreadable", false],
  ] as const) {
    const { message, close, successOpen, error, save } = setup(mode, false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
    if (success) {
      await save();
      expect(message).toHaveBeenCalledWith(mode === "schedule2" || mode === "coachGroup"
        ? "Тренировките са запазени успешно." : originalMessage);
      expect(close).toHaveBeenCalledWith(false);
      expect(successOpen).toHaveBeenCalledWith(true);
    } else {
      if (mode === "teamGroup") await expect(save()).rejects.toThrow(expectedError);
      else {
        await save();
        expect(error).toHaveBeenCalledWith(expectedError);
      }
      expect(message).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(successOpen).not.toHaveBeenCalled();
    }
  }
});

it.each(["teamGroup", "trainingGroup", "customGroup"] as const)("reports no notice, partial saves and confirmed saves in %s", async mode => {
  for (const notifications of [null, { historySaved: 1, total: 2, suppressed: 2, historyFailed: 1, deliveryDisabled: true }, { historySaved: 0, suppressed: 0, total: 0, deliveryDisabled: true }]) {
    const { message, blocked, save } = setup(mode, true);
    const fetch = vi.fn(async () => Response.json({ trainingDates: [date], deliveryDisabled: true, notifications, warning: "Synthetic warning" }));
    vi.stubGlobal("fetch", fetch);
    await save();
    expect(fetch).toHaveBeenCalledOnce();
    const text = message.mock.calls[0][0];
    expect(renderDialog(message, blocked)).toContain(">Запазено</span>");
    expect(text).toContain("Графикът е запазен.");
    expect(text).toContain("Synthetic warning");
    if (notifications) {
      expect(text).toContain("Външното изпращане е изключено");
      expect(text).toContain(`Запазени: ${notifications.historySaved}`);
    } else {
      expect(text).not.toContain("Запазени:");
    }
  }
});


function renderDialog(message: ReturnType<typeof vi.fn>, blocked: ReturnType<typeof vi.fn>) {
  return renderToStaticMarkup(createElement(TrainingScheduleSuccessDialog, {
    trainingDaysForm: {
      trainingDaysSuccessOpen: true,
      setTrainingDaysSuccessOpen: vi.fn(),
      trainingDaysSuccessMessage: message.mock.calls[0][0],
      trainingDaysSuccessBlocked: blocked.mock.calls[0][0],
    },
  }));
}

it.each(["teamGroup", "trainingGroup", "customGroup"] as const)("uses the response decision after late denial in %s", async mode => {
  const { message, blocked, save } = setup(mode, false);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ trainingDates: [date], deliveryDisabled: true, notifications: null })));
  await save();
  const html = renderDialog(message, blocked);
  expect(html).toContain(">Запазено</span>");
  expect(html).toContain("Графикът е запазен.");
});

it.each(["teamGroup", "trainingGroup", "customGroup"] as const)("reports unknown delivery on an allowed %s save", async mode => {
  const { message, blocked, save } = setup(mode, false);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ trainingDates: [date], notifications: { total: 0, sent: 0, failed: 0, historySaved: 0, historyFailed: 1 } })));
  await save();
  expect(message).toHaveBeenCalledWith(unknownMessage);
  expect(renderDialog(message, blocked)).toContain(">Запазено</span>");
});

it.each(["teamGroup", "trainingGroup", "customGroup"] as const)("rejects an explicit schedule save failure in %s", async mode => {
  const { message, error, save } = setup(mode, false);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: false, error: "Synthetic save failure" })));
  if (mode === "teamGroup") await expect(save()).rejects.toThrow("Synthetic save failure");
  else {
    await save();
    expect(error).toHaveBeenCalledWith("Synthetic save failure");
  }
  expect(message).not.toHaveBeenCalled();
});

const scheduleModes = ["teamGroup", "trainingGroup", "customGroup", "schedule2", "coachGroup"] as const;

it.each(scheduleModes.flatMap(mode => [
  { error: "Rejected" }, { ok: false }, { code: "REJECTED" },
].map(failure => ({ mode, failure }))))("rejects contradictory $mode save: $failure", async ({ mode, failure }) => {
  const valid = mode === "schedule2" ? { success: true } : mode === "coachGroup"
    ? { trainings: [], recurrences: [], version: "new" } : { trainingDates: [date] };
  const { message, close, successOpen, error, save } = setup(mode, false);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...valid, ...failure })));
  if (mode === "teamGroup") await expect(save()).rejects.toThrow(failure.error ?? "Неуспешно запазване на тренировъчните дни.");
  else {
    await save();
    const expected = failure.error ?? (mode === "schedule2" ? "Неуспешно запазване на тренировката."
      : mode === "coachGroup" ? "Неуспешно запазване на графика." : "Неуспешно запазване на тренировъчните дни.");
    expect(error).toHaveBeenCalledWith(expected);
  }
  expect(message).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(successOpen).not.toHaveBeenCalled();
});

it.each(["teamGroup", "trainingGroup"] as const)("rejects an empty date result after submitting a date in %s", async mode => {
  const { message, close, successOpen, error, save } = setup(mode, false);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ trainingDates: [] })));
  const expected = "Неуспешно запазване на тренировъчните дни.";
  if (mode === "teamGroup") await expect(save()).rejects.toThrow(expected);
  else {
    await save();
    expect(error).toHaveBeenCalledWith(expected);
  }
  expect(message).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(successOpen).not.toHaveBeenCalled();
});

it.each(["teamGroup", "trainingGroup", "customGroup"] as const)("accepts an empty schedule when no dates are submitted in %s", async mode => {
  const { message, close, save } = setup(mode, false, []);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ trainingDates: [] })));
  await save();
  expect(message).toHaveBeenCalledWith(originalMessage);
  expect(close).toHaveBeenCalledWith(false);
});

it("accepts a custom-group readback after a concurrent save clears the dates", async () => {
  const { message, close, save } = setup("customGroup", false);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ trainingDates: [] })));
  await save();
  expect(message).toHaveBeenCalledWith(originalMessage);
  expect(close).toHaveBeenCalledWith(false);
});
