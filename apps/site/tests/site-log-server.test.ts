import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSiteLogSources } from "../components/site-log";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubModelFetch(payload: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(payload),
    }),
  );
}

describe("site-log server loader", () => {
  it("loads desktop/web changelogs and normalizes the remote model payload", async () => {
    stubModelFetch({
      latestVersion: "1.4.0",
      releases: [
        {
          version: "1.4.0",
          date: "2026-10-25",
          summary: "模型摘要",
          sections: [{ title: "升级", items: [{ type: "feat", title: "新能力" }] }],
        },
      ],
    });

    const sources = await loadSiteLogSources("zh-Hant");
    expect(sources.desktop.status).toBe("ok");
    expect(sources.desktop.entries.length).toBeGreaterThan(0);
    expect(sources.web.status).toBe("ok");
    expect(sources.web.entries.length).toBeGreaterThan(0);
    expect(sources.model.status).toBe("ok");
    expect(sources.model.entries[0].version).toBe("1.4.0");
    expect(sources.model.entries[0].latest).toBe(true);
    // zh 前缀统一使用中文日志内容。
    expect(sources.desktop.entries[0].items?.[0]?.text ?? "").not.toMatch(/^[A-Za-z]/u);
  });

  it("uses English changelog content for non-zh locales", async () => {
    stubModelFetch({ releases: [] });
    const sources = await loadSiteLogSources("en");
    expect(sources.desktop.entries[0].items?.[0]?.text ?? "").toMatch(/^[A-Za-z]/u);
    expect(sources.web.entries[0].items?.[0]?.text ?? "").toMatch(/^[A-Za-z]/u);
  });

  it("marks the model source as failed when the remote fetch cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    const sources = await loadSiteLogSources("zh");
    expect(sources.model.status).toBe("error");
    expect(sources.model.entries).toEqual([]);
    expect(sources.desktop.status).toBe("ok");
  });

  it("rejects malformed model payloads instead of rendering partial garbage", async () => {
    stubModelFetch(["not", "a", "record"]);
    const sources = await loadSiteLogSources("en");
    expect(sources.model.status).toBe("error");
  });
});
