import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TrainingScheduleSuccessDialog } from "../_components/TrainingScheduleSuccessDialog";
import { afterEach, expect, it, vi } from "vitest";
import { createTrainingScheduleActions } from "./createTrainingScheduleActions";

const date = "2026-12-22";
const originalMessage = "Промените по графика са изпратени успешно.";
const unknownMessage = "Графикът е запазен. Резултатът за известията е неизвестен.";

function setup(mode: "teamGroup" | "trainingGroup" | "customGroup", deliveryDisabled: boolean) {
  const message = vi.fn();
  const blocked = vi.fn();
  const error = vi.fn();
  const noOp = vi.fn();
  const options = {
    deliveryDisabled, clubId: "synthetic", coachGroupId: "", selectedTeamGroup: 2015,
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
      trainingDaysEditorMode: mode, trainingEditorCustomGroupId: "custom",
      schedulerForm: {
        trainingDates: [date], trainingTime: "10:00", reminderDay: "25", overdueDay: "1",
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
      setTrainingDaysEditorGroups: noOp, setTrainingDaysEditorOpen: noOp,
      setTrainingDaysEditorSaving: noOp, setTrainingDaysEditorError: error,
      setTrainingDaysSuccessMessage: message, setTrainingDaysSuccessBlocked: blocked, setTrainingDaysSuccessOpen: noOp,
    },
  };
  const actions = createTrainingScheduleActions(options as unknown as Parameters<typeof createTrainingScheduleActions>[0]);
  return { message, blocked, error, save: mode === "teamGroup" ? () => actions.executeTeamGroupTrainingDaysSave([]) : actions.saveTrainingDaysFromTrainingModal };
}

afterEach(() => vi.unstubAllGlobals());

it.each(["teamGroup", "trainingGroup", "customGroup"] as const)("preserves the parse outcome and local save in %s", async mode => {
  for (const disabled of [true, false]) {
    const { message, blocked, error, save } = setup(mode, disabled);
    const fetch = vi.fn(async (_url: string) => new Response("unreadable", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await save();
    expect(message).toHaveBeenCalledWith(disabled ? unknownMessage : originalMessage);
    expect(renderDialog(message, blocked)).toContain(disabled ? ">Запазено</span>" : ">Изпратено</span>");
    expect(error).not.toHaveBeenCalledWith(expect.stringMatching(/.+/));
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toContain(mode === "teamGroup" ? "/scheduler" : mode === "trainingGroup" ? "/training-groups/group" : "/custom-training-groups/custom");
  }
});

it.each(["teamGroup", "trainingGroup", "customGroup"] as const)("reports no notice, partial saves and confirmed saves in %s", async mode => {
  for (const notifications of [null, { historySaved: 1, total: 2, suppressed: 2, historyFailed: 1, deliveryDisabled: true }, { historySaved: 0, suppressed: 0, total: 0, deliveryDisabled: true }]) {
    const { message, blocked, save } = setup(mode, true);
    const fetch = vi.fn(async () => Response.json({ deliveryDisabled: true, notifications, warning: "Synthetic warning" }));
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
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ deliveryDisabled: true, notifications: null })));
  await save();
  const html = renderDialog(message, blocked);
  expect(html).toContain(">Запазено</span>");
  expect(html).toContain("Графикът е запазен.");
});

it.each(["teamGroup", "trainingGroup", "customGroup"] as const)("reports unknown delivery on an allowed %s save", async mode => {
  const { message, blocked, save } = setup(mode, false);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ notifications: { total: 0, sent: 0, failed: 0, historySaved: 0, historyFailed: 1 } })));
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
