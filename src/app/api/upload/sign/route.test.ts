import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { createClient, updateBucket, createSignedUploadUrl, from } = vi.hoisted(() => ({
  createClient: vi.fn(),
  updateBucket: vi.fn(),
  createSignedUploadUrl: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({ createClient }));

async function sign(contentType: string | null = "image/png") {
  const { POST } = await import("./route");
  return POST(new NextRequest("https://app.example.com/api/upload/sign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(contentType === null ? {} : { contentType }),
  }));
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:8000");
  vi.stubEnv("SUPABASE_SERVICE_KEY", "server-only-key");
  vi.stubEnv("SUPABASE_BUCKET", "product-images");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://storage.example.com");
  updateBucket.mockResolvedValue({ error: null });
  createSignedUploadUrl.mockImplementation(async (path: string) => ({
    data: { path, token: "upload-token", signedUrl: "http://127.0.0.1:8000/internal" },
    error: null,
  }));
  from.mockReturnValue({ createSignedUploadUrl });
  createClient.mockReturnValue({ storage: { updateBucket, from } });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/upload/sign", () => {
  it("signs internally but returns the browser's public storage URL", async () => {
    const response = await sign();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(createClient).toHaveBeenCalledWith("http://127.0.0.1:8000", "server-only-key");
    expect(body).toEqual({
      bucket: "product-images",
      path: expect.stringMatching(/^uploads\/.*\.png$/),
      token: "upload-token",
      publicUrl: `https://storage.example.com/storage/v1/object/public/product-images/${body.path}`,
    });
    expect(JSON.stringify(body)).not.toContain("127.0.0.1");
    expect(JSON.stringify(body)).not.toContain("server-only-key");
  });

  it.each(["https://storage.example.com/supabase", "https://storage.example.com/supabase/"])(
    "preserves the public base path and normalizes trailing slashes: %s",
    async (url) => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
      vi.stubEnv("SUPABASE_BUCKET", "images & videos");
      const response = await sign();
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.publicUrl).toBe(
        `https://storage.example.com/supabase/storage/v1/object/public/images%20%26%20videos/${body.path}`,
      );
    },
  );

  it("supports explicitly configured local development URLs", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
    const response = await sign();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.publicUrl).toBe(`http://localhost:54321/storage/v1/object/public/product-images/${body.path}`);
  });

  it.each([
    undefined,
    "",
    "not-a-url",
    "/relative-url",
    "ftp://storage.example.com",
    "https://user:secret@storage.example.com",
    "https://storage.example.com?redirect=1",
    "https://storage.example.com#fragment",
  ])("rejects invalid public configuration without leaking the internal URL: %s", async (url) => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
    const response = await sign();
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ error: "Public image storage is not configured" });
    expect(JSON.stringify(body)).not.toMatch(/127\.0\.0\.1|localhost/);
    expect(createClient).not.toHaveBeenCalled();
  });

  it.each(["SUPABASE_URL", "SUPABASE_SERVICE_KEY"])("keeps the unconfigured signing response for missing %s", async (name) => {
    vi.stubEnv(name, "");
    const response = await sign();

    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ error: "Signed uploads not configured", fallback: true });
    expect(createClient).not.toHaveBeenCalled();
  });

  it.each([
    ["image/png", "png"], ["image/jpeg", "jpg"], ["image/webp", "webp"],
    ["image/gif", "gif"], ["video/mp4", "mp4"], ["video/webm", "webm"],
  ])("signs supported %s as .%s", async (mime, extension) => {
    const response = await sign(mime);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.path).toMatch(new RegExp(`\\.${extension}$`));
  });

  it.each(["text/html", "image/avif", "image/svg+xml", "", "application/octet-stream", null])("rejects unsupported or missing content type: %s", async (mime) => {
    const response = await sign(mime);

    expect(response.status).toBe(400);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("does not return a public URL when signing fails", async () => {
    createSignedUploadUrl.mockResolvedValue({ data: null, error: { message: "Signing failed" } });
    const response = await sign();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Could not create upload URL: Signing failed" });
  });
});
