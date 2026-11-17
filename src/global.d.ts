import type { ResearchRequest, ResearchReport } from "./domain/stockResearch.js";
import type { PortfolioAction, PortfolioResult } from "./domain/portfolioActions.js";
import type { WatchlistAction } from "./domain/watchlistGroups.js";
import type { ThsRequest, ThsStatus, ThsPreview } from "./services/ths/ledger.js";
import type { HoldingEditRequest } from "./domain/holdingEdit.js";
import type { AiSettings, Security, UserSettings } from "./config.js";
import type {
  AiRuntimeStatus,
  AppSnapshot,
  MarketDetail,
  MarketInstrumentRequest
} from "./domain/types.js";
import type { ProfileImportMode, ProfilePreview } from "./settings/profile.js";

export interface ProfileApplyResult {
  settings: UserSettings;
  preview: ProfilePreview;
  backupCreated: boolean;
}

export interface FloatingStockApi {
  stockResearch: (
    request: ResearchRequest
  ) => Promise<ResearchReport | ResearchReport[] | UserSettings>;
  thsRequest: (request: ThsRequest) => Promise<ThsStatus | ThsPreview | UserSettings>;
  portfolioAction: (request: PortfolioAction) => Promise<PortfolioResult>;
  removeWatchStock: (request: WatchlistAction) => Promise<PortfolioResult>;
  manageWatchlist: (request: WatchlistAction) => Promise<UserSettings>;
  updateHolding: (request: HoldingEditRequest) => Promise<UserSettings>;
  searchSecurities: (query: string) => Promise<Security[]>;
  addWatchStock: (security: Security, groupId?: string) => Promise<UserSettings>;
  notifyOnline: () => Promise<void>;
  getSnapshot: () => Promise<AppSnapshot>;
  getMarketDetail: (instrument: MarketInstrumentRequest) => Promise<MarketDetail>;
  pauseAlertsToday: () => Promise<void>;
  resumeAlerts: () => Promise<void>;
  onSnapshot: (callback: (snapshot: AppSnapshot) => void) => () => void;
  getSettings: () => Promise<UserSettings>;
  saveSettings: (settings: UserSettings) => Promise<UserSettings>;
  getAiStatus: () => Promise<AiRuntimeStatus>;
  setAiApiKey: (apiKey: string) => Promise<AiRuntimeStatus>;
  clearAiApiKey: () => Promise<AiRuntimeStatus>;
  testAiConnection: (request: { ai: AiSettings; apiKey?: string }) => Promise<AiRuntimeStatus>;
  onAiStatus: (callback: (status: AiRuntimeStatus) => void) => () => void;
  onSettings: (callback: (settings: UserSettings) => void) => () => void;
  openSettings: () => Promise<void>;
  hideWindow: () => Promise<void>;
  showFullWindow: () => Promise<void>;
  hideQuickView: () => Promise<void>;
  openExcelWorkspace: () => Promise<void>;
  controlExcelWindow: (action: "minimize" | "maximize" | "close") => Promise<void>;
  setActiveTab: (tabId: string) => Promise<UserSettings>;
  setBackgroundOpacity: (opacity: number) => Promise<UserSettings>;
  toggleTheme: () => Promise<UserSettings>;
  openExternal: (url: string) => Promise<void>;
  copyNewsContext: (eventId: string) => Promise<string>;
  previewProfile: (request: { text: string; mode: ProfileImportMode }) => Promise<ProfilePreview>;
  applyProfile: (request: { text: string; mode: ProfileImportMode }) => Promise<ProfileApplyResult>;
  copyProfilePrompt: () => Promise<string>;
  copyProfileExport: () => Promise<string>;
  hasProfileBackup: () => Promise<boolean>;
  restoreProfileBackup: () => Promise<UserSettings>;
  toggleClickThrough: (enabled: boolean) => Promise<void>;
}

declare global {
  interface Window {
    floatingStock?: FloatingStockApi;
  }
}
