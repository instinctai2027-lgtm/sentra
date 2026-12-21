/**
 * Educational YouTube gate.
 *
 * Deterministic and honest: if there is no transcript, the analysis is
 * metadata-only and the best possible decision is NEEDS_MANUAL_REVIEW. The
 * decision never claims a video was watched or understood when it was not.
 */

export type GateDecision = "APPROVED" | "APPROVED_WITH_LIMITS" | "NEEDS_MANUAL_REVIEW" | "REJECTED";

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** Domains the restricted embed player needs, and nothing else. */
export const EMBED_DOMAINS = [
  "www.youtube-nocookie.com",
  "www.youtube.com",
  "i.ytimg.com",
  "redirector.googlevideo.com",
];

export function extractVideoId(input: string): string | null {
  const raw = input.trim();
  if (ID_RE.test(raw)) return raw;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  if (!["youtube.com", "m.youtube.com", "youtu.be", "music.youtube.com"].includes(host)) return null;
  if (host === "youtu.be") {
    const id = url.pathname.split("/")[1] ?? "";
    return ID_RE.test(id) ? id : null;
  }
  if (url.pathname === "/watch") {
    const id = url.searchParams.get("v") ?? "";
    return ID_RE.test(id) ? id : null;
  }
  const match = /^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})$/.exec(url.pathname);
  return match ? match[1]! : null;
}

export type VideoMetadata = {
  videoId: string;
  title: string;
  channelTitle?: string;
  durationSeconds?: number;
  description?: string;
  transcript?: string | null;
};

export type CurriculumRef = { unitId: string; title: string; keywords: string[] };

export type GateInput = {
  metadata: VideoMetadata;
  units: CurriculumRef[];
  maxApprovedMinutes?: number;
  blockedKeywords?: string[];
};

export type GateResult = {
  decision: GateDecision;
  videoId: string;
  analysis: "transcript" | "metadata_only";
  relevance: number;
  relatedUnits: { unitId: string; title: string; score: number }[];
  allowedMinutes: number | null;
  reasons: string[];
};

const DEFAULT_BLOCKED = [
  "vlog", "prank", "gameplay", "reaction", "unboxing", "meme", "funny", "tiktok",
  "music video", "trailer", "movie", "series", "highlights",
];

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u0600-\u06FF]+/)
    .filter((token) => token.length > 2);
}

function scoreAgainst(text: string, units: CurriculumRef[]) {
  const haystack = new Set(tokenize(text));
  return units
    .map((unit) => {
      const needles = new Set([...tokenize(unit.title), ...unit.keywords.flatMap(tokenize)]);
      let hits = 0;
      for (const needle of needles) if (haystack.has(needle)) hits += 1;
      return { unitId: unit.unitId, title: unit.title, score: needles.size ? hits / needles.size : 0 };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}

export function evaluateVideo(input: GateInput): GateResult {
  const { metadata } = input;
  const reasons: string[] = [];
  const blocked = input.blockedKeywords ?? DEFAULT_BLOCKED;
  const title = metadata.title.toLowerCase();
  const transcript = metadata.transcript?.trim() ?? "";
  const analysis: GateResult["analysis"] = transcript ? "transcript" : "metadata_only";

  if (!ID_RE.test(metadata.videoId)) {
    return {
      decision: "REJECTED",
      videoId: metadata.videoId,
      analysis,
      relevance: 0,
      relatedUnits: [],
      allowedMinutes: null,
      reasons: ["invalid video id"],
    };
  }

  for (const word of blocked) {
    if (title.includes(word)) {
      reasons.push(`title contains "${word}"`);
    }
  }

  const corpus = `${metadata.title} ${metadata.description ?? ""} ${transcript}`;
  const relatedUnits = scoreAgainst(corpus, input.units);
  const relevance = relatedUnits[0]?.score ?? 0;
  const maxMinutes = input.maxApprovedMinutes ?? 45;

  if (reasons.length > 0) {
    return {
      decision: "REJECTED",
      videoId: metadata.videoId,
      analysis,
      relevance,
      relatedUnits,
      allowedMinutes: null,
      reasons,
    };
  }

  if (!transcript) {
    reasons.push("no transcript available: analysis is metadata-only, a human must confirm the content");
    return {
      decision: "NEEDS_MANUAL_REVIEW",
      videoId: metadata.videoId,
      analysis,
      relevance,
      relatedUnits,
      allowedMinutes: null,
      reasons,
    };
  }

  if (relevance < 0.2 || relatedUnits.length === 0) {
    reasons.push("no clear link to an approved curriculum unit");
    return {
      decision: "NEEDS_MANUAL_REVIEW",
      videoId: metadata.videoId,
      analysis,
      relevance,
      relatedUnits,
      allowedMinutes: null,
      reasons,
    };
  }

  const durationMinutes = metadata.durationSeconds ? Math.ceil(metadata.durationSeconds / 60) : null;
  if (durationMinutes && durationMinutes > maxMinutes) {
    reasons.push(`duration ${durationMinutes} min exceeds the ${maxMinutes} min limit`);
    return {
      decision: "APPROVED_WITH_LIMITS",
      videoId: metadata.videoId,
      analysis,
      relevance,
      relatedUnits,
      allowedMinutes: maxMinutes,
      reasons,
    };
  }

  reasons.push(`transcript matched ${relatedUnits.length} curriculum unit(s)`);
  return {
    decision: "APPROVED",
    videoId: metadata.videoId,
    analysis,
    relevance,
    relatedUnits,
    allowedMinutes: durationMinutes ?? maxMinutes,
    reasons,
  };
}

/** Player URL that keeps the user inside the controlled embed, not the YouTube site. */
export function embedUrl(videoId: string, startSeconds = 0): string {
  if (!ID_RE.test(videoId)) throw new Error("invalid video id");
  const params = new URLSearchParams({
    rel: "0",
    modestbranding: "1",
    playsinline: "1",
    disablekb: "1",
    iv_load_policy: "3",
    ...(startSeconds > 0 ? { start: String(startSeconds) } : {}),
  });
  return `https://www.youtube-nocookie.com/embed/${videoId}?${params.toString()}`;
}
