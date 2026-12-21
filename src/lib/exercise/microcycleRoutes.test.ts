import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ findMany: vi.fn(), saveCycle: vi.fn(), removeCycle: vi.fn(), after: vi.fn(), notify: vi.fn(), groups: vi.fn(), history: vi.fn(), deviceCount: vi.fn(), deviceLookup: vi.fn(), sdkSend: vi.fn(), sdkVapid: vi.fn() }));
vi.mock("next/server", async (original) => ({ ...await original(), after: mocks.after }));
vi.mock("web-push", () => ({ default: { sendNotification: mocks.sdkSend, setVapidDetails: mocks.sdkVapid } }));
vi.mock("@/lib/push/adminHistory", () => ({ saveAdminNotificationHistory: mocks.history }));
vi.mock("@/lib/push/microcycleNotifications", () => ({ notifyNewMicrocycle: mocks.notify }));
vi.mock("@/lib/db", () => ({ prisma: { trainingMicrocycleGroup: { findMany: mocks.findMany }, clubCustomTrainingGroup: { findMany: mocks.groups }, adminPushSubscription: { count: mocks.deviceCount, findMany: mocks.deviceLookup }, $transaction: (work: (tx: unknown) => unknown) => work("tx") } }));
vi.mock("@/lib/exercise/access", () => ({ authorizeTraining: vi.fn().mockResolvedValue({ roles: ["admin"] }), findTrainingPlanCoachGroup: vi.fn(), UUID_RE: /./ }));
vi.mock("@/lib/exercise/microcycleGroups", () => ({ microcycleGroups: vi.fn().mockResolvedValue({ club: { name: "Club" }, groups: [{ key: "custom:a", name: "А" }, { key: "custom:b", name: "Б" }] }) }));
vi.mock("@/lib/exercise/microcycleStore", async (original) => ({ ...await original(), saveCycle: mocks.saveCycle, removeCycle: mocks.removeCycle }));
import { DELETE, GET, POST } from "@/app/api/admin/clubs/[id]/training-plans/microcycles/route";
import { emptyCycle } from "@/lib/exercise/microcycle";
import { CycleConflict, RemovedLinks } from "@/lib/exercise/microcycleStore";
beforeEach(() => vi.clearAllMocks());
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const context = { params: Promise.resolve({ id: "club" }) };
const get = (week: string) => GET(new NextRequest(`http://localhost/api?week=${week}`), context);
const none = (key: string) => ({ key, cycleId: null });
const send = (method: "POST" | "DELETE", body: Record<string, unknown>) => (method === "POST" ? POST : DELETE)(new NextRequest("http://localhost/api", { method, body: JSON.stringify({ week: "2026-11-16", groupKey: "custom:a", cycleId: "c", revision: 2, content: emptyCycle(), ...body }) }), context);
it("returns server error instead of invalid week when database is unavailable", async () => { mocks.findMany.mockRejectedValue({ code: "P2021" }); const response = await get("2026-11-16"); expect(response.status).toBe(500); expect(await response.json()).toEqual({ error: "Микроциклите не могат да бъдат заредени. Опитайте отново." }); });
it("rejects an invalid date before querying cycles", async () => { expect((await get("2026-02-30")).status).toBe(400); expect(mocks.findMany).not.toHaveBeenCalled(); });
it("accepts the reported week with no saved cycles", async () => { mocks.findMany.mockResolvedValue([]); const response = await get("2026-11-16"); expect(response.status).toBe(200); expect((await response.json()).cycles).toEqual([]); });
it("lists the other groups of a shared microcycle for each group", async () => {
  const cycle = { id: "c", revision: 2, content: emptyCycle(), groups: [{ groupKey: "custom:a", groupName: "А" }, { groupKey: "custom:b", groupName: "Б" }] };
  mocks.findMany.mockResolvedValue([{ groupKey: "custom:a", groupName: "А", cycle, documents: [] }, { groupKey: "custom:b", groupName: "Б", cycle, documents: [] }]);
  const { cycles } = await (await GET(new NextRequest("http://localhost/api?week=2026-11-16&version=2"), context)).json();
  expect(cycles.map((c: { groupKey: string; shared: unknown }) => [c.groupKey, c.shared])).toEqual([["custom:a", [{ key: "custom:b", name: "Б" }]], ["custom:b", [{ key: "custom:a", name: "А" }]]]);
});
it("saves the microcycle for the added groups with the chosen scope", async () => {
  mocks.saveCycle.mockResolvedValue({ id: "c", revision: 3, content: emptyCycle() });
  expect((await send("POST", { addGroups: [{ key: "custom:b", cycleId: "old", revision: 4 }], scope: "group" })).status).toBe(200);
  expect(mocks.saveCycle).toHaveBeenCalledWith("tx", expect.objectContaining({ group: { key: "custom:a", name: "А" }, cycleId: "c", scope: "group",
    addGroups: [{ key: "custom:b", name: "Б", expected: { id: "old", revision: 4 } }] }));
});
it("rejects added groups that are unknown, repeated, or the same group", async () => {
  expect((await send("POST", { addGroups: [none("custom:x")] })).status).toBe(404);
  expect((await send("POST", { addGroups: [none("custom:b"), none("custom:b")] })).status).toBe(400);
  expect((await send("POST", { addGroups: [none("custom:a")] })).status).toBe(400);
  // The expected microcycle of an added group is necessary.
  expect((await send("POST", { addGroups: ["custom:b"] })).status).toBe(400);
  expect((await send("POST", { addGroups: [{ key: "custom:b", cycleId: "old" }] })).status).toBe(400);
  expect((await send("POST", { scope: "other" })).status).toBe(400);
  expect(mocks.saveCycle).not.toHaveBeenCalled();
});
it("requires the opened microcycle for a save or delete of a saved microcycle", async () => {
  expect((await send("POST", { cycleId: undefined })).status).toBe(400);
  expect((await send("DELETE", { cycleId: undefined })).status).toBe(400);
  expect(mocks.saveCycle).not.toHaveBeenCalled();
  expect(mocks.removeCycle).not.toHaveBeenCalled();
});
it("returns a conflict for an old revision", async () => {
  mocks.removeCycle.mockRejectedValue(new CycleConflict());
  expect((await send("DELETE", {})).status).toBe(409);
  expect(mocks.removeCycle).toHaveBeenCalledWith("tx", "club", "2026-11-16", "custom:a", "c", 2, 0);
  mocks.saveCycle.mockRejectedValue(new CycleConflict());
  expect((await send("POST", {})).status).toBe(409);
});
it("asks before it removes the plan links of deleted trainings", async () => {
  mocks.saveCycle.mockRejectedValueOnce(new RemovedLinks(3));
  const response = await send("POST", {});
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ removedLinks: 3 });
  expect(mocks.saveCycle).toHaveBeenCalledWith("tx", expect.objectContaining({ confirmedLinks: 0 }));
  mocks.saveCycle.mockResolvedValue({ id: "c", revision: 3, content: emptyCycle() });
  expect((await send("POST", { removedLinks: 3 })).status).toBe(200);
  expect(mocks.saveCycle).toHaveBeenLastCalledWith("tx", expect.objectContaining({ confirmedLinks: 3 }));
  for (const removedLinks of [true, "3", -1, 1.5]) expect((await send("POST", { removedLinks })).status).toBe(400);
});
it("asks before a delete removes the plan links of the group", async () => {
  mocks.removeCycle.mockRejectedValueOnce(new RemovedLinks(2));
  const response = await send("DELETE", {});
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ removedLinks: 2 });
  mocks.removeCycle.mockResolvedValue(undefined);
  expect((await send("DELETE", { removedLinks: 2 })).status).toBe(200);
  expect(mocks.removeCycle).toHaveBeenLastCalledWith("tx", "club", "2026-11-16", "custom:a", "c", 2, 2);
  expect((await send("DELETE", { removedLinks: "2" })).status).toBe(400);
});
it("does not ask to check the data when the database fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.saveCycle.mockRejectedValueOnce(Object.assign(new Error("Timed out"), { code: "P2024" }));
  const saved = await send("POST", {});
  expect(saved.status).toBe(500);
  expect((await saved.json()).error).toBe("Микроцикълът не може да бъде записан. Опитайте отново.");
  mocks.removeCycle.mockRejectedValueOnce(new Error("Timed out"));
  expect((await send("DELETE", {})).status).toBe(500);
  // An error in the request data stays a 400.
  expect((await send("POST", { week: "2026-02-30" })).status).toBe(400);
});
it("notifies the coaches only of the groups that get their first microcycle", async () => {
  mocks.saveCycle.mockResolvedValue({ id: "c", revision: 1, content: emptyCycle() });
  expect((await send("POST", { revision: 0, cycleId: undefined, addGroups: [none("custom:b")] })).status).toBe(201);
  expect(mocks.after).toHaveBeenCalledTimes(1);
  await mocks.after.mock.calls[0][0]();
  expect(mocks.notify).toHaveBeenCalledWith("club", "2026-11-16", ["custom:a", "custom:b"]);
  // A change of a saved microcycle and a replaced microcycle of an added group send nothing.
  mocks.after.mockClear();
  expect((await send("POST", { addGroups: [{ key: "custom:b", cycleId: "old", revision: 4 }] })).status).toBe(200);
  expect(mocks.after).not.toHaveBeenCalled();
  // A failed save sends nothing.
  mocks.saveCycle.mockRejectedValueOnce(new CycleConflict());
  expect((await send("POST", { revision: 0, cycleId: undefined })).status).toBe(409);
  expect(mocks.after).not.toHaveBeenCalled();
});

it("executes the deferred microcycle callback with the actual guard after late denial", async () => {
  vi.stubEnv("APP_ENV", "production");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected synthetic network attempt")));
  const actual = await vi.importActual<typeof import("@/lib/push/microcycleNotifications")>("@/lib/push/microcycleNotifications");
  mocks.notify.mockImplementation(actual.notifyNewMicrocycle);
  mocks.saveCycle.mockResolvedValue({ id: "c", revision: 1, content: emptyCycle() });
  mocks.groups.mockResolvedValue([{ id: "a", name: "Synthetic", coachGroupId: "coach" }]);
  mocks.deviceCount.mockResolvedValue(2);
  mocks.history.mockResolvedValue({ id: "synthetic" });
  expect((await send("POST", { revision: 0, cycleId: undefined })).status).toBe(201);
  expect(mocks.after).toHaveBeenCalledOnce();
  expect(mocks.history).not.toHaveBeenCalled();
  vi.stubEnv("APP_ENV", "ci");
  await mocks.after.mock.calls[0][0]();
  expect(mocks.history).toHaveBeenCalledOnce();
  expect(mocks.deviceCount).toHaveBeenCalledOnce();
  expect(mocks.deviceLookup).not.toHaveBeenCalled();
  expect(mocks.sdkSend).not.toHaveBeenCalled();
  expect(mocks.sdkVapid).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
