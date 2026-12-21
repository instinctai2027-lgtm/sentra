import { and, eq, sql } from "drizzle-orm";
import { allowlistRules, appRules, settings } from "@/db/schema";
import type { Db } from "./db";
import { DEFAULT_SETTINGS } from "./types";
import type { Category, DomainKind } from "./validation";

type DomainSeed = [pattern: string, kind: DomainKind];
type AppSeed = [name: string, match: string];

const DOMAIN_SEEDS: Record<Exclude<Category, "custom">, DomainSeed[]> = {
  university: [
    // His own platforms. Hosts below were read from each page's HTML on 21 Dec 2026.
    ["barmagthalk.pyramitech.com", "exact"],
    ["pyramitech.com", "suffix"],
    ["student.sherbeniacademy.com", "exact"],
    ["assets.mediadelivery.net", "suffix"],
    // English/Arabic centre platforms: attended in person. Both answer 403 to a
    // non-browser client behind Cloudflare, so their own asset hosts are unverified.
    ["bassthalk.com", "suffix"],
    ["fullmark-en.com", "suffix"],
    ["challenges.cloudflare.com", "suffix"],
    ["fonts.googleapis.com", "exact"],
    ["fonts.gstatic.com", "exact"],
    ["coursera.org", "suffix"],
    ["edx.org", "suffix"],
    ["khanacademy.org", "suffix"],
    ["openstax.org", "suffix"],
    ["overleaf.com", "suffix"],
    ["instructure.com", "suffix"],
    ["moodle.org", "suffix"],
    ["scholar.google.com", "exact"],
    ["drive.google.com", "exact"],
    ["docs.google.com", "exact"],
    ["classroom.google.com", "exact"],
    ["mail.google.com", "exact"],
  ],
  german: [
    ["learngerman.dw.com", "exact"],
    ["dw.com", "suffix"],
    ["goethe.de", "suffix"],
    ["lingolia.com", "suffix"],
    ["dict.cc", "suffix"],
    ["leo.org", "suffix"],
    ["verbformen.de", "suffix"],
    ["deutsch.info", "suffix"],
    ["schubert-verlag.de", "suffix"],
  ],
  programming: [
    // His programming platform. Static HTML shows no third-party hosts; if the app
    // calls an API on a sibling subdomain, add it from the dashboard.
    ["progclub.eissasabry.com", "exact"],
    ["eissasabry.com", "suffix"],
    ["github.com", "suffix"],
    ["githubusercontent.com", "suffix"],
    ["gitlab.com", "suffix"],
    ["developer.mozilla.org", "exact"],
    ["stackoverflow.com", "suffix"],
    ["stackexchange.com", "suffix"],
    ["freecodecamp.org", "suffix"],
    ["w3schools.com", "suffix"],
    ["docs.python.org", "suffix"],
    ["pypi.org", "suffix"],
    ["files.pythonhosted.org", "suffix"],
    ["npmjs.com", "suffix"],
    ["registry.npmjs.org", "exact"],
    ["nodejs.org", "suffix"],
    ["devdocs.io", "suffix"],
    ["roadmap.sh", "suffix"],
    ["cppreference.com", "suffix"],
    ["learn.microsoft.com", "suffix"],
    ["vercel.com", "suffix"],
    ["leetcode.com", "suffix"],
    ["neetcode.io", "suffix"],
  ],
  ai: [
    ["chatgpt.com", "suffix"],
    ["chat.openai.com", "exact"],
    ["claude.ai", "suffix"],
    ["gemini.google.com", "exact"],
    ["aistudio.google.com", "exact"],
    ["perplexity.ai", "suffix"],
    ["huggingface.co", "suffix"],
    ["copilot.microsoft.com", "exact"],
    ["deepseek.com", "suffix"],
    ["grok.com", "suffix"],
  ],
};

const APP_SEEDS: Record<Exclude<Category, "custom">, AppSeed[]> = {
  university: [
    ["Chrome", "chrome.exe"],
    ["Edge", "msedge.exe"],
    ["Firefox", "firefox.exe"],
    ["PDF reader", "acrord32.exe"],
  ],
  german: [
    ["Chrome", "chrome.exe"],
    ["Edge", "msedge.exe"],
  ],
  programming: [
    ["VS Code", "code.exe"],
    ["Windows Terminal", "windowsterminal.exe"],
    ["PowerShell", "powershell.exe"],
    ["Command Prompt", "cmd.exe"],
    ["Python", "python.exe"],
    ["Git", "git.exe"],
    ["Chrome", "chrome.exe"],
  ],
  ai: [["Chrome", "chrome.exe"]],
};

/** Applied once for a fresh account. Everything here is editable afterwards. */
export async function seedUserDefaults(db: Db, userId: string): Promise<void> {
  const existingDomains = await db
    .select({ id: allowlistRules.id })
    .from(allowlistRules)
    .where(eq(allowlistRules.userId, userId))
    .limit(1);

  if (existingDomains.length === 0) {
    const rows: (typeof allowlistRules.$inferInsert)[] = [];
    for (const [category, seeds] of Object.entries(DOMAIN_SEEDS)) {
      for (const [pattern, kind] of seeds) {
        rows.push({ userId, category, pattern, kind, note: null, enabled: true });
      }
    }
    rows.push(
      { userId, category: "custom", pattern: "objects.githubusercontent.com", kind: "suffix", note: "NekoRay releases", enabled: true },
      { userId, category: "custom", pattern: "time.windows.com", kind: "suffix", note: "clock sync", enabled: true },
    );
    if (rows.length) await db.insert(allowlistRules).values(rows).onConflictDoNothing();
  }

  const existingApps = await db
    .select({ id: appRules.id })
    .from(appRules)
    .where(eq(appRules.userId, userId))
    .limit(1);
  if (existingApps.length === 0) {
    const rows: (typeof appRules.$inferInsert)[] = [];
    const seen = new Set<string>();
    for (const [category, seeds] of Object.entries(APP_SEEDS)) {
      for (const [name, match] of seeds) {
        if (seen.has(match)) continue;
        seen.add(match);
        rows.push({ userId, category, name, match, enabled: true });
      }
    }
    rows.push(
      { userId, category: "custom", name: "NekoRay", match: "nekoray.exe", enabled: true },
      { userId, category: "custom", name: "NekoRay (4.x)", match: "nekobox.exe", enabled: true },
    );
    if (rows.length) await db.insert(appRules).values(rows).onConflictDoNothing();
  }

  await db
    .insert(settings)
    .values({ userId, data: { ...DEFAULT_SETTINGS } })
    .onConflictDoNothing();
}

export async function countEnabled(db: Db, userId: string): Promise<{ domains: number; apps: number }> {
  const domains = await db
    .select({ id: allowlistRules.id })
    .from(allowlistRules)
    .where(and(eq(allowlistRules.userId, userId), eq(allowlistRules.enabled, true)));
  const apps = await db
    .select({ id: appRules.id })
    .from(appRules)
    .where(and(eq(appRules.userId, userId), eq(appRules.enabled, true)));
  return { domains: domains.length, apps: apps.length };
}

/**
 * His actual study platforms. Applied on every sign-in with ON CONFLICT DO NOTHING,
 * so an account created before these existed still picks them up.
 */
export const PLATFORM_DOMAINS: { pattern: string; kind: DomainKind; category: Category; note: string }[] = [
  { pattern: "progclub.eissasabry.com", kind: "exact", category: "programming", note: "programming platform" },
  { pattern: "eissasabry.com", kind: "suffix", category: "programming", note: "programming platform parent domain" },
  { pattern: "barmagthalk.pyramitech.com", kind: "exact", category: "university", note: "Arabic platform (not history)" },
  { pattern: "pyramitech.com", kind: "suffix", category: "university", note: "parent domain of barmagthalk" },
  // Confirmed by him: sherbeniacademy is the history platform and must stay
  // reachable in every session, so it lives in the always-on category.
  { pattern: "student.sherbeniacademy.com", kind: "exact", category: "custom", note: "history platform (always on)" },
  { pattern: "assets.mediadelivery.net", kind: "suffix", category: "custom", note: "media CDN used by the history platform" },
  { pattern: "bassthalk.com", kind: "suffix", category: "university", note: "Arabic centre platform (in person)" },
  { pattern: "fullmark-en.com", kind: "suffix", category: "university", note: "English centre platform (in person)" },
  { pattern: "challenges.cloudflare.com", kind: "suffix", category: "custom", note: "Cloudflare bot check used by both centre logins" },
  { pattern: "fonts.googleapis.com", kind: "exact", category: "custom", note: "web fonts" },
  { pattern: "fonts.gstatic.com", kind: "exact", category: "custom", note: "web fonts" },
];

export async function ensurePlatformSeeds(db: Db, userId: string): Promise<number> {
  const rows = PLATFORM_DOMAINS.map((entry) => ({
    userId,
    category: entry.category,
    pattern: entry.pattern,
    kind: entry.kind,
    note: entry.note,
    enabled: true,
  }));
  // Insert new platforms and keep the category/note of existing ones in step, so
  // an account seeded before a correction is fixed on the next sign-in.
  const written = await db
    .insert(allowlistRules)
    .values(rows)
    .onConflictDoUpdate({
      target: [allowlistRules.userId, allowlistRules.pattern],
      set: { category: sql`excluded.category`, note: sql`excluded.note`, kind: sql`excluded.kind`, enabled: true },
    })
    .returning({ id: allowlistRules.id });
  return written.length;
}
