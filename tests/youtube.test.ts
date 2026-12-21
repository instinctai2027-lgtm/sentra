import { describe, expect, it } from "vitest";
import { embedUrl, evaluateVideo, extractVideoId, type CurriculumRef } from "@/lib/youtube";

const units: CurriculumRef[] = [
  { unitId: "u1", title: "Cybersecurity fundamentals", keywords: ["phishing", "authentication", "password"] },
  { unitId: "u2", title: "Web applications", keywords: ["html", "http", "browser"] },
];

describe("video id extraction", () => {
  it("accepts the url shapes a person actually pastes", () => {
    expect(extractVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractVideoId("https://youtu.be/dQw4w9WgXcQ?t=30")).toBe("dQw4w9WgXcQ");
    expect(extractVideoId("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractVideoId("https://www.youtube.com/embed/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
  });

  it("rejects look-alikes and other sites", () => {
    for (const bad of [
      "https://youtube.com.evil.tld/watch?v=dQw4w9WgXcQ",
      "https://vimeo.com/123456",
      "https://www.youtube.com/watch?v=short",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(extractVideoId(bad)).toBeNull();
    }
  });
});

describe("gate decisions", () => {
  it("says metadata-only when there is no transcript instead of pretending it analysed the video", () => {
    const result = evaluateVideo({
      metadata: { videoId: "dQw4w9WgXcQ", title: "Cybersecurity: phishing and authentication explained" },
      units,
    });
    expect(result.analysis).toBe("metadata_only");
    expect(result.decision).toBe("NEEDS_MANUAL_REVIEW");
    expect(result.reasons.join(" ")).toContain("metadata-only");
  });

  it("approves a transcript that matches a unit", () => {
    const result = evaluateVideo({
      metadata: {
        videoId: "dQw4w9WgXcQ",
        title: "Phishing and authentication",
        durationSeconds: 900,
        transcript: "This lesson covers phishing emails, password hygiene and authentication factors.",
      },
      units,
    });
    expect(result.decision).toBe("APPROVED");
    expect(result.relatedUnits[0]!.unitId).toBe("u1");
    expect(result.allowedMinutes).toBe(15);
  });

  it("limits long videos and rejects entertainment titles", () => {
    const long = evaluateVideo({
      metadata: {
        videoId: "dQw4w9WgXcQ",
        title: "Authentication deep dive",
        durationSeconds: 3 * 3600,
        transcript: "authentication factors password phishing",
      },
      units,
    });
    expect(long.decision).toBe("APPROVED_WITH_LIMITS");
    expect(long.allowedMinutes).toBe(45);

    const prank = evaluateVideo({
      metadata: { videoId: "dQw4w9WgXcQ", title: "PRANK on my teacher", transcript: "phishing" },
      units,
    });
    expect(prank.decision).toBe("REJECTED");
  });
});

describe("embed url", () => {
  it("stays on the nocookie embed with recommendations off", () => {
    const url = embedUrl("dQw4w9WgXcQ");
    expect(url.startsWith("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?")).toBe(true);
    expect(url).toContain("rel=0");
    expect(() => embedUrl("bad")).toThrow();
  });
});
