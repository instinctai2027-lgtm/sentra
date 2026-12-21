import type { Category, DomainKind } from "./validation";

export type UserSettings = {
  defaultSessionMinutes: number;
  minSessionMinutes: number;
  enforceApps: boolean;
  blockQuic: boolean;
  blockDoh: boolean;
  allowSystemApps: boolean;
  adBlockEnabled: boolean;
  emergencyAutoEndMinutes: number;
  examPassScore: number;
  availableStudyMinutes: number;
  stopPassphraseHash: string | null;
  recoveryNote: string;
  language: "ar" | "en";
};

export const DEFAULT_SETTINGS: UserSettings = {
  defaultSessionMinutes: 60,
  minSessionMinutes: 10,
  enforceApps: true,
  blockQuic: true,
  blockDoh: true,
  allowSystemApps: true,
  adBlockEnabled: true,
  emergencyAutoEndMinutes: 240,
  examPassScore: 80,
  availableStudyMinutes: 180,
  stopPassphraseHash: null,
  recoveryNote: "",
  language: "ar",
};

export type AllowRule = { pattern: string; kind: DomainKind; category: Category };
export type AppRule = { match: string; name: string };

export type CommandType = "start_session" | "stop_session" | "update_config" | "ping";

export type StartSessionPayload = {
  sessionId: string;
  category: Category;
  plannedMinutes: number;
  hardStopAt: string;
  allowlist: AllowRule[];
  apps: AppRule[];
  options: {
    enforceApps: boolean;
    blockQuic: boolean;
    blockDoh: boolean;
    allowSystemApps: boolean;
  };
};

export type StopSessionPayload = { sessionId: string; reason: string };

export type AgentCommand = {
  id: string;
  type: CommandType;
  sessionId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
  expiresAt: string | null;
  signature: string;
};
