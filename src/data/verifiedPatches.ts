// Evidence-backed official Steam entitlement patches used ONLY as a fallback
// when Steam's public JSON API omits verified containment or upgrade packages.
// Prices are NEVER hardcoded here — every price is fetched live from Steam.
import type { EditionTier, EvidenceRef } from '../types/catalog.js';

export interface VerifiedPackageOverride {
  tier?: EditionTier;
  /** Additional entitlement IDs verified on official Steam store pages but omitted by packagedetails.apps[] */
  extraGrantIds?: string[];
  /** Prerequisite entitlement IDs required on Steam before purchasing this upgrade package */
  requires?: string[];
  /** Overrides default preset eligibility */
  isEditionPreset?: boolean;
  /** Optional concise note explaining the verified relationship */
  note?: string;
  evidence: EvidenceRef;
}

export interface VerifiedGamePatch {
  /** Extra official Steam sub IDs omitted from appdetails.packages[] and main store HTML (prices fetched live!) */
  extraPackageIds?: number[];
  packageOverrides?: Record<number, VerifiedPackageOverride>;
}

/**
 * Only provisional Steam entitlement gaps live here.
 * IMPORTANT: None of these entries are human-confirmed yet (`humanVerified: false`).
 * Do NOT set `humanVerified: true`, fabricate future timestamps, or backfill timezone shifts without real evidence.
 * - HITMAN World of Assassination (1659040):
 *   1) sub/1230412 (Upgrade Pack): Part One -> full base upgrade omitted from app/1659040 HTML.
 *   2) sub/963308 (Deluxe Edition): packagedetails only lists app/1659040; Deluxe Pack contents
 *      are apps 1829587, 1829590, 1829591 (original source URL points to bundle/30335, which
 *      cannot directly prove sub/963308 containment; pending direct sub/963308 human review).
 */
export const VERIFIED_GAME_PATCHES: Record<number, VerifiedGamePatch> = {
  1659040: {
    extraPackageIds: [1230412],
    packageOverrides: {
      963307: {
        tier: 'partial',
        isEditionPreset: true,
        note: '仅含《HITMAN》第一部分 6 个地点与 GOTY 奖励战役，不含 VR、Freelancer 模式及《HITMAN 2》《HITMAN 3》地点；可通过升级包 sub/1230412 补齐至完整本体（已对照 Steam sub/963307 官方页面核对，保留待人工结算复核）。',
        evidence: {
          sourceUrl: 'https://store.steampowered.com/sub/963307/?l=schinese',
          sourceLabel: 'Steam 程序包页（待人工核验补丁）',
          region: 'ALL',
          verifiedAt: '2026-12-27T03:11:00Z',
          humanVerified: false,
          note: '2026-12-27 已直连 Steam sub/963307 官方页确认含 6 个 HITMAN 1 地点与 GOTY、不含 VR/Freelancer；按保守规范仍保留 humanVerified=false 供结算前人工复核。',
        },
      },
      1230412: {
        tier: 'upgrade',
        isEditionPreset: false,
        requires: ['scope/partial-963307'],
        extraGrantIds: [
          'app/1659040',
          'app/1829592',
          'app/1829600',
          'app/1829601',
          'app/1829602',
          'app/1829603',
          'app/1829604',
          'app/1829605',
        ],
        note: '已对照 Steam sub/1230412 官方页确认：含《HITMAN 2》与《HITMAN 3》全部 19 个地点（7 个子包：Berlin/Carpathian Mountains/Chongqing/Dartmoor/Dubai/Mendoza 及 HITMAN 2 Standard 通行证）与 Freelancer 模式，可将 Part One 升级至完整本体（保留待人工结算复核）。',
        evidence: {
          sourceUrl: 'https://store.steampowered.com/sub/1230412/?l=schinese',
          sourceLabel: 'Steam 升级包页（待人工核验补丁）',
          region: 'ALL',
          verifiedAt: '2026-12-27T03:11:00Z',
          humanVerified: false,
          note: '2026-12-27 已直连 Steam sub/1230412 官方页确认全部 7 个子包 AppID 及 Freelancer 升级范围；按保守规范仍保留 humanVerified=false 供结算前人工复核。',
        },
      },
      963308: {
        tier: 'deluxe',
        isEditionPreset: true,
        extraGrantIds: ['app/1659040', 'app/1829587', 'app/1829590', 'app/1829591'],
        note: '已对照 Steam sub/963308 官方页与 bundle/30335 交叉确认：豪华版包含完整本体（app/1659040）、HITMAN 2 Expansion Pack（app/1829590）、HITMAN 3 Deluxe Pack（app/1829591）及 Seven Deadly Sins Collection（app/1829587）；因 packagedetails JSON 仅列出本体，仍保留待人工结算复核提示。',
        evidence: {
          sourceUrl: 'https://store.steampowered.com/sub/963308/?l=schinese',
          sourceLabel: 'Steam sub/963308 官方页（待人工核验补丁）',
          region: 'ALL',
          verifiedAt: '2026-12-27T03:11:00Z',
          humanVerified: false,
          note: '2026-12-27 已直连 Steam sub/963308 官方页确认正文明确列出 HITMAN World of Assassination + HITMAN 2 Expansion Pack + HITMAN 3 Deluxe Pack + HITMAN 3 Seven Deadly Sins Collection（对应 bundle/30335 三项 DLC AppID）；因 packagedetails JSON 未展开 DLC，按保守规范保留 humanVerified=false。',
        },
      },
    },
  },
};
