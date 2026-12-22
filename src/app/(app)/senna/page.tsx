import { and, eq, isNull } from "drizzle-orm";
import { redirect } from "next/navigation";
import { agents } from "@/db/schema";
import type { AgentStatus } from "@/db/schema";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { Badge, Card, SectionTitle, Stat } from "@/components/ui";
import { SennaChat } from "@/components/SennaChat";
import { SennaSource } from "@/components/SennaSource";
import { getAiStored, toPublic } from "@/lib/ai-config";

export const dynamic = "force-dynamic";

export default async function SennaPage() {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);

  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.userId, session.user.id), isNull(agents.revokedAt)))
    .limit(1);

  const status = (agent?.status ?? null) as (AgentStatus & { tutor?: TutorState }) | null;
  const tutor = status?.tutor ?? null;
  const linked = Boolean(agent);
  const online = Boolean(agent?.lastSeenAt && Date.now() - new Date(agent.lastSeenAt).getTime() < 120_000);
  const modelUp = Boolean(tutor?.reachable && tutor?.modelAvailable);
  const examActive = status?.mode === "EXAM_MODE";

  // A hosted key means Senna answers from the server, with nothing installed anywhere.
  const ai = toPublic(await getAiStored(db, session.user.id));
  const hostedReady = ai.mode === "hosted" && ai.ready;

  const state = hostedReady
    ? { tone: "good" as const, label: ai.model || t("sennaReady") }
    : !linked
    ? { tone: "warn" as const, label: t("sennaNoAgent") }
    : !online
      ? { tone: "warn" as const, label: t("sennaAgentOffline") }
      : !tutor?.reachable
        ? { tone: "bad" as const, label: t("sennaTutorDown") }
        : !tutor.modelAvailable
          ? { tone: "warn" as const, label: t("sennaModelMissing") }
          : { tone: "good" as const, label: t("sennaReady") };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-white">{t("sennaTitle")}</h1>
          <p className="mt-1 text-xs text-mist-400">{t("sennaIntro")}</p>
        </div>
        <Badge tone={state.tone}>{state.label}</Badge>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t("sennaModel")} value={tutor?.model ?? "—"} />
        <Stat label={t("sennaLoaded")} value={tutor?.modelAvailable ? t("yes") : t("no")} />
        <Stat label={t("sennaChunks")} value={tutor?.chunks ?? 0} hint={t("sennaChunksHint")} />
        <Stat label={t("sennaAllowance")} value={tutor?.allowance?.remaining ?? "—"} hint={t("sennaAllowanceHint")} />
      </div>

      {examActive ? (
        <Card>
          <SectionTitle>{t("sennaExamTitle")}</SectionTitle>
          <p className="text-sm text-mist-200">{t("sennaExamBlocked")}</p>
        </Card>
      ) : null}

      <SennaSource initial={ai} lang={lang} />

      {!modelUp && !hostedReady ? (
        <Card>
          <SectionTitle>{t("sennaSetup")}</SectionTitle>
          <ol className="list-inside list-decimal space-y-1.5 text-sm text-mist-200">
            <li>{t("sennaStep1")}</li>
            <li>{t("sennaStep2")}</li>
            <li>{t("sennaStep3")}</li>
            <li>{t("sennaStep4")}</li>
          </ol>
          <p className="mt-3 text-xs text-mist-400">{t("sennaNothingFaked")}</p>
        </Card>
      ) : null}

      <Card>
        <SectionTitle>{t("sennaAskTitle")}</SectionTitle>
        <SennaChat
          disabled={examActive || (!modelUp && !hostedReady)}
          labels={{
            ask: t("sennaAsk"),
            sending: t("sennaSending"),
            waiting: t("sennaWaiting"),
            placeholder: t("sennaPlaceholder"),
            failed: t("sennaFailed"),
            refusedExam: t("sennaRefusedExam"),
            offline: t("sennaChatOffline"),
            empty: t("sennaEmpty"),
          }}
        />
      </Card>

      {tutor?.avoidance ? (
        <Card>
          <SectionTitle>{t("sennaAvoidance")}</SectionTitle>
          <p className="text-sm text-mist-200">
            {tutor.avoidance.state === "avoiding" ? t("sennaAvoiding") : t("sennaOnTrack")}
          </p>
          {tutor.avoidance.reasonAr ? <p className="mt-1 text-xs text-mist-400">{tutor.avoidance.reasonAr}</p> : null}
        </Card>
      ) : null}
    </>
  );
}

type TutorState = {
  reachable: boolean;
  model: string | null;
  modelAvailable: boolean;
  chunks: number;
  allowance: { remaining?: number; limit?: number } | null;
  avoidance?: { state: string; reasonAr?: string } | null;
};
