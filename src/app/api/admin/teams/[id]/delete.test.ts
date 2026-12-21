import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DELETE } from "./route";
const mocks = vi.hoisted(() => ({ session: vi.fn(), password: vi.fn(), user: vi.fn(), transaction: vi.fn(), destroy: vi.fn(), team: vi.fn(), remove: vi.fn(), cards: vi.fn() }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: mocks.session, verifyPassword: mocks.password }));
vi.mock("@/lib/db", () => ({ prisma: { user: { findMany: mocks.user }, $transaction: mocks.transaction } }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy: mocks.destroy } } }));
const context = { params: Promise.resolve({ id: "club" }) };
function request(body: unknown = { password: "correct" }, origin = "http://localhost") {
  return new NextRequest("http://localhost/api/admin/teams/club", { method: "DELETE", headers: { cookie: "admin_session=test", origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
beforeEach(() => {
    vi.stubEnv("APP_ENV", "production");
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ sub: "user", roles: ["admin"] });
  mocks.user.mockResolvedValue([{ password: "hash", roles: ["admin"] }]);
  mocks.password.mockReturnValue(true);
  mocks.team.mockResolvedValue({ id: "club", imagePublicId: "image", players: [{ id: "player", images: [] }] });
  mocks.destroy.mockResolvedValue({ result: "ok" });
  mocks.transaction.mockImplementation(fn => fn({ club: { findUnique: mocks.team, delete: mocks.remove }, card: { deleteMany: mocks.cards } }));
});
it.each([null, { sub: "coach", roles: ["coach"] }])("rejects unauthorized sessions before any deletion", async session => {
  mocks.session.mockResolvedValue(session);
  expect((await DELETE(request(), context)).status).toBe(session ? 403 : 401);
  expect(mocks.transaction).not.toHaveBeenCalled();
  expect(mocks.destroy).not.toHaveBeenCalled();
});
it.each([{}, null, { password: 123 }, { password: "" }, { password: "x".repeat(1025) }])("requires a valid password body", async body => {
  expect((await DELETE(request(body), context)).status).toBe(400);
  expect(mocks.transaction).not.toHaveBeenCalled();
});
it("rejects foreign origins", async () => {
  expect((await DELETE(request({}, "https://evil.invalid"), context)).status).toBe(403);
  expect(mocks.user).not.toHaveBeenCalled();
  expect(mocks.transaction).not.toHaveBeenCalled();
});
it("rejects incorrect passwords and coach credentials", async () => {
  mocks.password.mockReturnValue(false);
  expect((await DELETE(request(), context)).status).toBe(403);
  mocks.password.mockReturnValue(true);
  mocks.user.mockResolvedValue([{ password: "hash", roles: ["coach"] }]);
  expect((await DELETE(request(), context)).status).toBe(403);
  mocks.user.mockResolvedValue([]);
  expect((await DELETE(request(), context)).status).toBe(403);
  expect(mocks.transaction).not.toHaveBeenCalled();
  expect(mocks.destroy).not.toHaveBeenCalled();
});
it("verifies the admin sign-in password and preserves deletion and media cleanup", async () => {
  expect((await DELETE(request(), context)).status).toBe(200);
  expect(mocks.user).toHaveBeenCalledWith({ select: { password: true, roles: true } });
  expect(mocks.password).toHaveBeenCalledWith("correct", "hash");
  expect(mocks.remove).toHaveBeenCalledWith({ where: { id: "club" } });
  expect(mocks.destroy).toHaveBeenCalledOnce();
});
it("accepts the admin sign-in password with a legacy session after accounts are seeded", async () => {
  mocks.session.mockResolvedValue({ sub: "env-admin", roles: ["admin"] });
  expect((await DELETE(request(), context)).status).toBe(200);
});
it("allows the environment login only while no accounts exist", async () => {
  vi.stubEnv("ADMIN_PASSWORD", "correct");
  try {
    mocks.session.mockResolvedValue({ sub: "env-admin", roles: ["admin"] });
    mocks.password.mockReturnValue(false);
    expect((await DELETE(request(), context)).status).toBe(403);
    mocks.user.mockResolvedValue([]);
    expect((await DELETE(request({ password: "wrong" }), context)).status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect((await DELETE(request(), context)).status).toBe(200);
  } finally { vi.unstubAllEnvs(); }
});
it("returns not found without media cleanup", async () => {
  mocks.team.mockResolvedValue(null);
  expect((await DELETE(request(), context)).status).toBe(404);
  expect(mocks.destroy).not.toHaveBeenCalled();
});
it("does not clean up media when the database deletion fails", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    mocks.remove.mockRejectedValue(new Error("database failure"));
    expect((await DELETE(request(), context)).status).toBe(500);
    expect(mocks.destroy).not.toHaveBeenCalled();
  } finally { log.mockRestore(); }
});

afterEach(() => vi.unstubAllEnvs());

it("deletes the local team and counts suppressed media cleanup", async () => {
  vi.stubEnv("APP_ENV", "ci");
  const response = await DELETE(request(), context);
  expect(await response.json()).toEqual({ success: true, id: "club", mediaCleanupSuppressed: 1 });
  expect(mocks.remove).toHaveBeenCalledOnce();
  expect(mocks.destroy).not.toHaveBeenCalled();
});
