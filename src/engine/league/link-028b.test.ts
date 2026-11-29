// 지시서 028b: 리그와 우리 용병단 연결(공적 점수, 승강, 정산 보상, 등급 효과, NPC 실력 보정, 계약자 활약도 연결)
import { describe, expect, it } from 'vitest';
import { tables, type GameTables } from '../../data';
import { advanceDay, dispatch, newGame, type GameState } from '../game';
import { generateRift, riftReward, type Rift } from '../rift';
import { createRng } from '../rng';
import { initLeague, PLAYER_TEAM_ID, settleSeason, setPlayerScore } from './league';
import { contractorRewards, meritPoints, playerExternalActivities, rankMultiplier, riskMultiplier, settlementReward, supplyWeights, tierEffect } from './link';

const tiers = [...tables.league.rules.tiers].sort((a, b) => a.order - b.order);
const L = tables.league.rules.season.length;
const g = (seed = 'lk') => newGame(tables, { seed, guildName: 'g', baseCityId: 'seoul', protagonist: { name: 'm' } });
const riftOf = (tier: string, level = 10, over: Partial<Rift> = {}): Rift => ({
  ...generateRift(tables, 'seoul', 1, 'R', createRng('r'), { tier }),
  ...over,
  enemies: [{ monsterId: tables.monsters[0].id, grade: 'low', level, row: 'front' }],
});

describe('028b 공적 점수', () => {
  it('점수 = 기본 × (1 + 0.05 × 레벨) × 결과 비율 × 위험도 배율. 위험도가 높을수록 크고, 압도는 접전의 0.4배', () => {
    const r = riftOf('gate', 10);
    const fair = meritPoints(tables, r, 'victory', ['fair', 'fair']);
    expect(fair).toBeCloseTo(tables.league.merit.basePoints.gate * (1 + tables.progression.rewardLevelScale * 10), 1);
    const order = ['crush', 'safe', 'fair', 'risky', 'hopeless'];
    const pts = order.map((x) => meritPoints(tables, r, 'victory', [x, x]));
    for (let i = 1; i < pts.length; i++) expect(pts[i]).toBeGreaterThan(pts[i - 1]);
    expect(pts[0] / fair).toBeCloseTo(0.4, 2);
    expect(meritPoints(tables, r, 'retreat', ['fair', 'fair'])).toBeCloseTo(fair * tables.progression.rewardRatioByOutcome.retreat, 1);
    expect(meritPoints(tables, r, 'defeat', ['fair', 'fair'])).toBe(0);
    expect(meritPoints(tables, { ...r, stable: true }, 'victory', ['fair', 'fair'])).toBeCloseTo(fair * tables.progression.stablePassageRewardRatio, 1);
    // 범위로 보이면 두 구간 배율의 평균
    expect(riskMultiplier(tables, ['crush', 'fair'])).toBeCloseTo((0.4 + 1) / 2, 9);
  });

  it('파견에서 돌아오면 공적 점수가 리그에 들어가고 기록(최근 20건)이 남는다', () => {
    let s = g();
    const guild = s.mercenaries.filter((m) => m.affiliation.kind === 'guild');
    const rift = s.rifts.find((r) => r.cityId === 'seoul')!;
    s = dispatch(tables, s, rift.id, guild.map((m) => ({ mercId: m.id, row: tables.roles.find((x) => x.id === m.role)!.defaultRow as 'front' | 'back' })));
    const ex = s.expeditions[0];
    expect(ex.risk).toHaveLength(2);
    for (let i = 0; i < 8 && !s.league.player.scoreLog.length; i++) s = advanceDay(tables, s).state;
    const log = s.league.player.scoreLog[0];
    const rep = s.reports.at(-1)!;
    expect(log).toMatchObject({ season: 1, riftName: rift.name, riftTier: rift.tier, outcome: rep.outcome, risk: ex.risk });
    expect(log.points).toBe(meritPoints(tables, rift, rep.outcome, ex.risk));
    expect(s.league.player.score).toBe(log.points);
  });
});

describe('028b 등급 효과', () => {
  it('미진은 리프트 생성이 이전과 같다(가중치 배율 1)', () => {
    for (const city of tables.cities)
      for (let i = 0; i < 200; i++) {
        const a = generateRift(tables, city.id, 3, `x${i}`, createRng(`same:${city.id}:${i}`));
        const b = generateRift(tables, city.id, 3, `x${i}`, createRng(`same:${city.id}:${i}`), undefined, [], supplyWeights(tables, 'mijin', city.riftSpawn.tierWeights));
        expect(b).toEqual(a);
      }
  });

  it('등급이 오르면 관문·항로 가중치가 커지고, 곱한 뒤 모두 0이면 원래 가중치를 쓴다', () => {
    const w = tables.cities[0].riftSpawn.tierWeights;
    const top = supplyWeights(tables, 'gyeokjin', w);
    expect(top.gate / w.gate).toBeCloseTo(1.8, 9);
    expect(top.crack / w.crack).toBeCloseTo(0.4, 9);
    const t: GameTables = { ...tables, league: { ...tables.league, tierEffects: { tiers: { ...tables.league.tierEffects.tiers, mijin: { riftSupplyMul: { crack: 0, gate: 0, route: 0 }, rewardMul: 1 } } } } };
    expect(supplyWeights(t, 'mijin', w)).toEqual(w);
    expect(() => generateRift(t, 'seoul', 1, 'z', createRng('z'), undefined, [], supplyWeights(t, 'mijin', w))).not.toThrow();
  });

  it('리프트 보수는 등급 배율만큼(제로·아르케만, 재료는 그대로)', () => {
    const r = riftOf('gate', 20);
    const base = riftReward(tables, r, 'victory');
    const up = riftReward(tables, r, 'victory', tierEffect(tables, 'gangjin').rewardMul);
    // 내림 전 값에 곱하므로 '기본 × 1.5'와 내림 차이(1 미만 × 1.5)만큼만 다를 수 있다
    expect(up.zero).toBeGreaterThanOrEqual(Math.floor(base.zero * 1.5));
    expect(up.zero).toBeLessThanOrEqual(Math.floor((base.zero + 1) * 1.5));
    expect(up.materials).toEqual(base.materials);
  });

  it('게임 안에서도 우리 등급을 읽는다: 등급을 올리면 리프트 공급 비율이 바뀐다', () => {
    const count = (tier: string) => {
      let s = g('supply');
      s = { ...s, league: { ...s.league, player: { ...s.league.player, tier } } };
      const by: Record<string, number> = {};
      for (let i = 0; i < 40; i++) {
        const r = advanceDay(tables, s);
        s = r.state;
        for (const e of r.events) if (e.type === 'riftSpawned') { const t = s.rifts.find((x) => x.id === e.riftId)!.tier; by[t] = (by[t] ?? 0) + 1; }
      }
      return by;
    };
    const low = count('mijin');
    const high = count('gyeokjin');
    expect((high.crack ?? 0) / Object.values(high).reduce((a, x) => a + x, 0)).toBeLessThan((low.crack ?? 0) / Object.values(low).reduce((a, x) => a + x, 0));
  });
});

describe('028b 정산 보상', () => {
  it('순위 보정은 1위 +20% ~ 꼴등 −20% 직선', () => {
    expect(rankMultiplier(tables, 1, 10)).toBeCloseTo(1.2, 9);
    expect(rankMultiplier(tables, 10, 10)).toBeCloseTo(0.8, 9);
    expect(rankMultiplier(tables, 1, 4)).toBeCloseTo(1.2, 9);
    expect(rankMultiplier(tables, 4, 4)).toBeCloseTo(0.8, 9);
  });

  it('보상 부등식: 모든 인접 등급에서 위 등급 꼴등 > 아래 등급 1위(제로·아르케)', () => {
    for (let i = 1; i < tiers.length; i++) {
      const up = settlementReward(tables, tiers[i].id, tiers[i].teams, tiers[i].teams);
      const down = settlementReward(tables, tiers[i - 1].id, 1, tiers[i - 1].teams);
      expect(up.zero, `${tiers[i].id} 꼴등 > ${tiers[i - 1].id} 1위`).toBeGreaterThan(down.zero);
      expect(up.arche).toBeGreaterThan(down.arche);
    }
  });

  it('간이 정산(15·30·45일)은 본 정산 기준의 12%(순위 보정 포함), 승강 없음, 계약자 보상 없음', () => {
    let s = g('cp');
    const tierBefore = s.league.player.tier;
    for (let i = 0; i < 15; i++) s = advanceDay(tables, s).state;
    const cp = s.league.player.rewardLog.filter((e) => e.kind === 'checkpoint');
    expect(cp).toHaveLength(1);
    const e = cp[0];
    expect(e.day).toBe(15);
    expect(e).toMatchObject(settlementReward(tables, tierBefore, e.rank, 10, 0.12));
    expect(s.league.player.rewardLog.some((x) => x.kind === 'contractor')).toBe(false);
    expect(s.league.player.tier).toBe(tierBefore);
  });

  it('본 정산: 정산 전 등급 기준 보상, 승격은 그 뒤. 우리 자리도 등급별 팀 수를 유지한다', () => {
    let s = g('season');
    for (let i = 0; i < L - 1; i++) s = advanceDay(tables, s).state;
    s = { ...s, league: { ...s.league, player: { ...s.league.player, score: 999999 } } };
    const zero0 = s.resources.zero;
    const r = advanceDay(tables, s);
    const ev = r.events.find((e) => e.type === 'league' && e.kind === 'season');
    expect(ev).toMatchObject({ type: 'league', kind: 'season', tier: 'mijin', rank: 1, to: 'yakjin' });
    const reward = settlementReward(tables, 'mijin', 1, 10);
    expect(r.state.league.player.rewardLog.find((e) => e.kind === 'season')).toMatchObject({ tier: 'mijin', rank: 1, ...reward });
    expect(r.state.resources.zero).toBeGreaterThanOrEqual(zero0 + reward.zero - 1000); // 유지비 등 다른 정산과 섞여도 보상이 들어간다
    expect(r.state.league.player.tier).toBe('yakjin');
    expect(r.state.league.player.score).toBe(0);
    for (const tier of tables.league.rules.tiers) {
      const n = r.state.league.teams.filter((x) => x.tier === tier.id).length + (r.state.league.player.tier === tier.id ? 1 : 0);
      expect(n).toBe(tier.teams);
    }
  });

  it('계약자 보상: 역할별 상위 5위 안의 우리 계약자만, 1위 아르케 9 ~ 5위 5. 출전 0은 제외', () => {
    const lg = initLeague(tables, 'cr', tables.roster.map((r) => r.name));
    const ext = [
      { id: 'm01', name: 'a', role: 'shield', season: 99999, career: null },
      { id: 'm02', name: 'b', role: 'archer', season: 0, career: null },
      { id: 'm03', name: 'c', role: 'healer', season: null, career: null },
    ];
    const got = contractorRewards(tables, lg, L, ext);
    expect(got).toEqual([{ mercId: 'm01', role: 'shield', rank: 1, arche: 9 }]);
  });

  it('우리 계약자 활약도는 길드 계약자 중 기록이 있는 사람만 외부 입력으로 들어간다(팀 id player)', () => {
    let s = g('ext');
    const guild = s.mercenaries.filter((m) => m.affiliation.kind === 'guild');
    const rift = s.rifts.find((r) => r.cityId === 'seoul')!;
    s = dispatch(tables, s, rift.id, guild.map((m) => ({ mercId: m.id, row: tables.roles.find((x) => x.id === m.role)!.defaultRow as 'front' | 'back' })));
    for (let i = 0; i < 8 && !s.mercenaries.some((m) => m.activity); i++) s = advanceDay(tables, s).state;
    const ext = playerExternalActivities(tables, s.mercenaries, s.day);
    expect(ext.map((e) => e.id).sort()).toEqual(guild.map((m) => m.id).sort());
    for (const e of ext) expect(e.season).not.toBeNull();
  });
});

describe('028b NPC 실력 보정', () => {
  it('보정은 ±0.08 안이고 시즌·등급이 바뀌어도 유지된다. teams.json 값이 있으면 그 값', () => {
    const lg = initLeague(tables, 'off', []);
    const before = new Map(lg.teams.map((x) => [x.id, x.strengthOffset]));
    for (const v of before.values()) expect(Math.abs(v)).toBeLessThanOrEqual(0.08);
    expect(new Set(before.values()).size).toBeGreaterThan(10);
    for (let i = 0; i < 4; i++) settleSeason(tables, lg);
    for (const x of lg.teams) expect(x.strengthOffset).toBe(before.get(x.id));
    const t: GameTables = { ...tables, league: { ...tables.league, teams: tables.league.teams.map((x) => (x.id === 'oboro' ? { ...x, strengthOffset: 0.05 } : x)) } };
    expect(initLeague(t, 'off', []).teams.find((x) => x.id === 'oboro')!.strengthOffset).toBe(0.05);
  });
});

describe('028b 결정성', () => {
  it('같은 시드·같은 진행이면 점수·순위·보상이 같다', () => {
    const run = () => {
      let s: GameState = g('det');
      for (let i = 0; i < 20; i++) {
        const guild = s.mercenaries.filter((m) => m.affiliation.kind === 'guild' && !s.expeditions.some((e) => e.party.some((p) => p.mercId === m.id)) && !m.injury);
        const rift = s.rifts.find((r) => r.cityId === 'seoul');
        if (rift && guild.length >= 3) s = dispatch(tables, s, rift.id, guild.slice(0, 4).map((m) => ({ mercId: m.id, row: tables.roles.find((x) => x.id === m.role)!.defaultRow as 'front' | 'back' })));
        s = advanceDay(tables, s).state;
      }
      return { player: s.league.player, res: s.resources };
    };
    const a = run();
    expect(a.player.scoreLog.length).toBeGreaterThan(0);
    expect(run()).toEqual(a);
  });

  it('리그 자리 id는 player', () => {
    const lg = initLeague(tables, 'pid', []);
    setPlayerScore(lg, 5);
    expect(lg.player.score).toBe(5);
    expect(PLAYER_TEAM_ID).toBe('player');
  });
});
