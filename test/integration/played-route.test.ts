import { revalidatePath } from "next/cache";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.resetModules();
});

it.each([
  { secret: undefined, token: "example-secret", status: 401 },
  { secret: "configured", token: "wrong", status: 401 },
  { secret: "configured", token: "configured", status: 201 }
])("the game route revalidates the homepage only on success ($token)", async ({ secret, token, status }) => {
  vi.stubEnv("PRESENCE_INGEST_SECRET", secret);
  const routePath = "../../examples/next-basic/app/api/presence/played/route.ts";
  const { POST }: { POST: (request: Request) => Promise<Response> } = await import(routePath);

  const response = await POST(new Request("https://example.test/api/presence/played", {
    body: JSON.stringify({ title: "MCOC" }),
    headers: { authorization: `Bearer ${token}` },
    method: "POST"
  }));

  expect(response.status).toBe(status);

  if (status === 201) {
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith("/");
  } else {
    expect(revalidatePath).not.toHaveBeenCalled();
  }
});
