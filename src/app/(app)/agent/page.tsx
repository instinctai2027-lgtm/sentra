import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { formatDateTime } from "@/lib/format";
import { getLang, translate } from "@/lib/i18n";
import { listAgents } from "@/lib/store";
import { Badge, Card, SectionTitle } from "@/components/ui";
import { PairAgent, RevokeAgent } from "@/components/PairAgent";

export const dynamic = "force-dynamic";

export default async function AgentPage() {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  const agents = await listAgents(db, session.user.id);

  return (
    <>
      <h1 className="text-lg font-semibold text-white">{t("agent")}</h1>

      <Card>
        <SectionTitle>{t("pairing")}</SectionTitle>
        <PairAgent
          labels={{
            generate: t("generateCode"),
            code: t("pairingCode"),
            help: t("pairingHelp"),
            copy: t("copy"),
            copied: t("copied"),
          }}
        />
        <div className="mt-4 rounded-xl border border-white/10 bg-ink-950/60 p-3">
          <p className="label mb-1">{t("installGuide")}</p>
          <pre className="overflow-x-auto text-[11px] leading-relaxed text-mist-200" dir="ltr">
{`# 1. On the Windows laptop, in an elevated PowerShell:
cd agent
.\\install.ps1 -ServerUrl https://<this-dashboard>

# 2. Pair this device with the code above:
study-lockdown pair --code XXXX-XXXX

# 3. Verify enforcement end to end:
study-lockdown verify`}
          </pre>
        </div>
      </Card>

      <Card>
        <SectionTitle>{t("agentStatus")}</SectionTitle>
        {agents.length === 0 ? (
          <p className="text-sm text-mist-400">{t("noAgent")}</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {agents.map((agent) => {
              const lastSeen = agent.lastSeenAt ? new Date(agent.lastSeenAt).getTime() : 0;
              const online = Boolean(lastSeen && Date.now() - lastSeen < 90_000);
              return (
                <li key={agent.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div>
                    <p className="text-sm text-white">{agent.name}</p>
                    <p className="text-[11px] text-mist-400">
                      {agent.platform} · {agent.version ?? "-"} · {t("lastSeen")}:{" "}
                      {agent.lastSeenAt ? formatDateTime(agent.lastSeenAt, lang) : t("neverSeen")}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={online ? "good" : "bad"}>{online ? t("connected") : t("offline")}</Badge>
                    <RevokeAgent agentId={agent.id} label={t("revoke")} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
