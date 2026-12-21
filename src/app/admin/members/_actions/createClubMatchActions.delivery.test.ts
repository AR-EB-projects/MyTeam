import { afterEach, expect, it, vi } from "vitest";
import { createClubMatchActions } from "./createClubMatchActions";

afterEach(() => vi.unstubAllGlobals());

it("reports a completed match save with a string notification result", async () => {
  const error = vi.fn();
  const closeEditor = vi.fn();
  const message = vi.fn();
  const openSuccess = vi.fn();
  const blocked = vi.fn();
  const refresh = vi.fn(async () => []);
  const noOp = vi.fn();
  const options = {
    deliveryDisabled: false,
    clubId: "synthetic-club",
    matchEditorState: {
      matchEventType: "match", matchSelectedDates: ["2026-12-22"],
      matchDetailsPerDay: {}, matchExistingIdByDate: {}, matchTeamGroups: [],
      setMatchEditorError: error, setMatchEditorSaving: noOp,
      setMatchSelectedDates: noOp, setMatchDetailsPerDay: noOp,
      setMatchTeamGroups: noOp, setMatchExistingIdByDate: noOp,
    },
    trainingGroups: { isCustomTrainingGroupMode: false, customTrainingGroups: [] },
    trainingAttendanceState: { weekColorFilter: null },
    trainingDaysForm: {
      setTrainingDaysSuccessMessage: message, setTrainingDaysSuccessOpen: openSuccess,
      setTrainingDaysSuccessBlocked: blocked,
    },
    setScheduleEventModalOpen: closeEditor, setClubMatches: noOp,
    fetchTrainingWeekSessions: refresh,
  } as unknown as Parameters<typeof createClubMatchActions>[0];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
    Response.json(init?.method === "POST"
      ? { success: true, notifications: "unreadable", warning: "Synthetic warning" }
      : { matches: [] }),
  ));

  await createClubMatchActions(options).handleSaveMatch();

  expect(error).toHaveBeenCalledWith("");
  expect(error).not.toHaveBeenCalledWith(expect.stringMatching(/.+/));
  expect(closeEditor).toHaveBeenCalledWith(false);
  expect(refresh).toHaveBeenCalledOnce();
  expect(blocked).toHaveBeenCalledWith(true);
  expect(message).toHaveBeenCalledWith("Мачът е запазен. Резултатът за известията е неизвестен. Внимание: Synthetic warning");
  expect(openSuccess).toHaveBeenCalledWith(true);
});
