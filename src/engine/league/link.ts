/**
 * 리그와 우리 용병단 연결(지시서 028b): 공적 점수, 정산 보상(간이·본), 등급 효과(리프트 공급·보수), 우리 계약자 활약도 연결.
 * 수치는 league/merit.json, tier-effects.json, rewards.json([제안] 임시값). 상태를 바꾸는 일은 game.ts가 하고 여기는 계산만 한다.
 */
import type { GameTables, Outcome } from '../../data';
import { activityScore, currentSeasonTally } from '../contribution';
import type { Rift } from '../rift';
import { riftLevel } from '../rift';
import { memberRankings, PLAYER_TEAM_ID, tierStandings, type ExternalActivity, type LeagueState } from './league';

/** 등급 효과(없는 등급이면 효과 없음) */
export function tierEffect(tables: GameTables, tierId: string) {
  return tables.league.tierEffects.tiers[tierId] ?? { riftSupplyMul: {}, rewardMul: 1 };
}

/** 우리 용병단의 현재 등급으로 곱한 리프트 출현 가중치. 곱한 뒤 모두 0이면 원래 가중치 */
export function supplyWeights(tables: GameTables, tierId: string, weights: Record<string, number>): Record<string, number> {
  const mul = tierEffect(tables, tierId).riftSupplyMul;
  const out = Object.fromEntries(Object.entries(weights).map(([k, w]) => [k, w * (mul[k] ?? 1)]));
  return Object.values(out).some((w) => w > 0) ? out : weights;
}

/** 위험도 배율: 파견 때 보이던 구간. 범위([가장 좋은, 가장 나쁜])면 두 배율의 평균 */
export function riskMultiplier(tables: GameTables, risk: [string, string]): number {
  const m = tables.league.merit.riskMultipliers;
  return ((m[risk[0]] ?? 1) + (m[risk[1]] ?? 1)) / 2;
}

/**
 * 공적 점수 = 리프트 기본 점수 × (1 + rewardLevelScale × 몬스터 레벨) × 결과 비율 × 안정화 통로 배율 × 위험도 배율. 소수 첫째 자리까지.
 */
export function meritPoints(tables: GameTables, rift: Rift, outcome: Outcome, risk: [string, string]): number {
  const prog = tables.progression;
  const base = tables.league.merit.basePoints[rift.tier] ?? 0;
  const v =
    base *
    (1 + prog.rewardLevelScale * riftLevel(rift)) *
    prog.rewardRatioByOutcome[outcome] *
    (rift.stable ? prog.stablePassageRewardRatio : 1) *
    riskMultiplier(tables, risk);
  return Math.round(v * 10) / 10;
}

/** 우리 용병단의 등급 안 순위(1부터)와 등급 팀 수 */
export function playerStanding(tables: GameTables, league: LeagueState, seasonDay: number): { tier: string; rank: number; teams: number } {
  const rows = tierStandings(tables, league, seasonDay)[league.player.tier];
  return { tier: league.player.tier, rank: rows.findIndex((r) => r.id === PLAYER_TEAM_ID) + 1, teams: rows.length };
}

/** 순위 보정: 1위 rankBonusTop ~ 꼴등 rankBonusBottom을 순위에 따라 직선으로 */
export function rankMultiplier(tables: GameTables, rank: number, teams: number): number {
  const r = tables.league.rewards;
  const f = teams > 1 ? (rank - 1) / (teams - 1) : 0;
  return 1 + r.rankBonusTop + (r.rankBonusBottom - r.rankBonusTop) * f;
}

/** 정산 보상(등급 기본값 × 순위 보정 × 비율). 본 정산은 ratio 1, 간이 정산은 checkpointRatio. 내림 */
export function settlementReward(tables: GameTables, tierId: string, rank: number, teams: number, ratio = 1): { zero: number; arche: number } {
  const base = tables.league.rewards.tiers[tierId] ?? { zero: 0, arche: 0 };
  const m = rankMultiplier(tables, rank, teams) * ratio;
  return { zero: Math.floor(base.zero * m), arche: Math.floor(base.arche * m) };
}

/** 리그 순위에 넣을 우리 계약자의 활약도(지시서 028b 6절). 길드 계약자 중 기록이 있는 사람만. 팀 id는 player */
export function playerExternalActivities(
  tables: GameTables,
  mercs: { id: string; name: string; role: string; affiliation: { kind: string }; activity?: Parameters<typeof currentSeasonTally>[1] }[],
  day: number,
): ExternalActivity[] {
  return mercs
    .filter((m) => m.affiliation.kind === 'guild' && m.activity)
    .map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      season: activityScore(tables, m.role, currentSeasonTally(tables, m.activity, day)),
      career: activityScore(tables, m.role, m.activity!.career),
    }));
}

/**
 * 계약자 보상(본 정산에서만): 우리 계약자의 시즌 활약도를 역할별로 NPC와 견줘, 상위 top명 안이면 아르케(1위부터 archeByRank)와 충성도.
 * external은 시즌 마지막 날 기준(playerExternalActivities). 출전 0(활약도 없음)은 제외된다.
 */
export function contractorRewards(
  tables: GameTables,
  league: LeagueState,
  seasonDay: number,
  external: ExternalActivity[],
): { mercId: string; role: string; rank: number; arche: number }[] {
  const cfg = tables.league.rewards.contractor;
  const out: { mercId: string; role: string; rank: number; arche: number }[] = [];
  for (const role of tables.roles.filter((r) => r.enabled).map((r) => r.id)) {
    const rows = memberRankings(tables, league, { day: seasonDay, scope: 'season', role, external: external.filter((e) => e.role === role) });
    for (const r of rows.slice(0, cfg.top)) {
      if (r.teamId !== PLAYER_TEAM_ID) continue;
      out.push({ mercId: r.id, role, rank: r.rank, arche: cfg.archeByRank[r.rank - 1] ?? 0 });
    }
  }
  return out;
}
