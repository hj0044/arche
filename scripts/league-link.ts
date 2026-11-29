// 지시서 028b: 리그 연결 임시값 조정용 요약. 사용: npm run league-link -- [일수(기본 180)] [시드(기본 link)] [시드 수(기본 4)]
// 정책 3가지로 자동 플레이해 시즌마다 우리 용병단 공적 점수·순위·승강·보상, 등급별 리프트 공급 비율, 제로·아르케 증가를 요약한다.
//   보통: npm run days와 같은 자동 플레이(거점 도시에서 몬스터 레벨이 가장 낮은 리프트, 3명 이상이면 출발)
//   효율: 갈 수 있는 리프트마다 자동 편성 위험도로 기대 공적 점수 ÷ 파견 일수가 가장 큰 곳(무모는 피함)
//   소극: 6일에 한 번만 보통 정책으로 파견
import { getRiftTier, type GameTables } from '../src/data';
import { autoParty } from '../src/engine/autoParty';
import { isAvailable, newGame, type GameState } from '../src/engine/game';
import { meritPoints } from '../src/engine/league/link';
import { travelDays, tables } from '../src/data';
import { riftAutoRisk } from '../src/engine/status';
import { autoplayDay, type PickDispatch } from './autoplay';

const WIN_BY_RISK: Record<string, number> = { crush: 0.95, safe: 0.82, fair: 0.62, risky: 0.37, hopeless: 0.12 };

const efficient: PickDispatch = (t, s) => {
  const guild = s.mercenaries.filter((m) => m.affiliation.kind === 'guild');
  const free = s.mercenaries.filter((m) => isAvailable(s, m.id));
  if (free.length < Math.min(3, guild.length)) return null;
  let best: { riftId: string; value: number } | null = null;
  for (const r of s.rifts) {
    const travel = travelDays(t, s.baseCityId, r.cityId);
    if (r.deadlineDay !== null && s.day + travel > r.deadlineDay) continue;
    const risk = riftAutoRisk(t, s, r);
    if (!risk || risk.estimate.worst.id === 'hopeless') continue;
    const tiers: [string, string] = [risk.estimate.best.id, risk.estimate.worst.id];
    const p = (WIN_BY_RISK[tiers[0]] + WIN_BY_RISK[tiers[1]]) / 2;
    const exp = meritPoints(t, r, 'victory', tiers) * p + meritPoints(t, r, 'retreat', tiers) * (1 - p) * 0.5;
    const value = exp / Math.max(1, r.durationDays + travel * 2);
    if (!best || value > best.value) best = { riftId: r.id, value };
  }
  if (!best) return null;
  const rift = s.rifts.find((r) => r.id === best!.riftId)!;
  const party = autoParty(t, s, rift).map((p) => ({ mercId: p.mercId, row: p.row ?? (t.roles.find((x) => x.id === s.mercenaries.find((m) => m.id === p.mercId)!.role)!.defaultRow as 'front' | 'back') }));
  return party.length ? { riftId: rift.id, party } : null;
};

const passive = (every: number): PickDispatch => (t, s) => {
  if (s.day % every !== 1) return null;
  const free = s.mercenaries.filter((m) => isAvailable(s, m.id));
  const target = s.rifts.filter((r) => r.cityId === s.baseCityId).sort((a, b) => a.enemies[0].level - b.enemies[0].level)[0];
  if (!target || free.length < 3) return null;
  return { riftId: target.id, party: free.slice(0, 5).map((m) => ({ mercId: m.id, row: t.roles.find((x) => x.id === m.role)!.defaultRow as 'front' | 'back' })) };
};

export interface SeasonSummary {
  season: number;
  points: number;
  rank: number;
  teams: number;
  tier: string;
  to: string;
  zero: number;
  arche: number;
  /** 정산 보상 합(간이 + 본 + 계약자) */
  rewardZero: number;
  rewardArche: number;
  spawned: Record<string, number>;
  sorties: number;
}

export function runPolicy(t: GameTables, seed: string, days: number, pick?: PickDispatch): SeasonSummary[] {
  let s: GameState = newGame(t, { seed, guildName: '시험 길드', baseCityId: 'seoul', protagonist: { name: '마스터' } });
  const out: SeasonSummary[] = [];
  const fresh = (st: GameState): SeasonSummary => ({ season: st.league.season, points: 0, rank: 0, teams: 0, tier: st.league.player.tier, to: st.league.player.tier, zero: 0, arche: 0, rewardZero: 0, rewardArche: 0, spawned: {}, sorties: 0 });
  let cur = fresh(s);
  let zero0 = s.resources.zero;
  let arche0 = s.resources.arche;
  for (let d = 0; d < days; d++) {
    const r = autoplayDay(t, s, () => {}, pick);
    s = r.state;
    for (const e of r.events) {
      if (e.type === 'riftSpawned') {
        const rift = s.rifts.find((x) => x.id === e.riftId);
        if (rift) cur.spawned[rift.tier] = (cur.spawned[rift.tier] ?? 0) + 1;
      }
      if (e.type === 'returned') cur.sorties += 1;
      if (e.type === 'league') {
        cur.rewardZero += e.zero + 0;
        cur.rewardArche += e.arche + (e.contractors ?? []).reduce((a, c) => a + c.arche, 0);
        if (e.kind === 'season') {
          const h = s.league.history.at(-1)!;
          cur.points = h.standings[e.tier].find((x) => x.id === 'player')!.score;
          cur.rank = e.rank;
          cur.teams = h.standings[e.tier].length;
          cur.to = e.to ?? e.tier;
          cur.zero = s.resources.zero - zero0;
          cur.arche = s.resources.arche - arche0;
          zero0 = s.resources.zero;
          arche0 = s.resources.arche;
          out.push(cur);
          cur = fresh(s);
        }
      }
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [daysArg = '180', seed = 'link', nArg = '4'] = process.argv.slice(2);
  const days = Number(daysArg);
  const seeds = Array.from({ length: Number(nArg) }, (_, i) => `${seed}-${i + 1}`);
  const tierName = (id: string) => tables.league.rules.tiers.find((x) => x.id === id)!.name;
  const policies: [string, PickDispatch | undefined][] = [
    ['보통', undefined],
    ['효율', efficient],
    ['소극', passive(6)],
  ];
  console.log(`${days}일, 시드 ${seeds.join(', ')}`);
  for (const [name, pick] of policies) {
    console.log(`\n## ${name}`);
    console.log('| 시드 | 시즌 | 등급 | 공적 점수 | 순위 | 승강 | 정산 보상(제로/아르케) | 시즌 제로·아르케 증가 | 공략 | 리프트 공급(균열/관문/항로) |');
    console.log('|---|---|---|---|---|---|---|---|---|---|');
    for (const sd of seeds) {
      for (const r of runPolicy(tables, sd, days, pick)) {
        const sp = ['crack', 'gate', 'route'].map((k) => r.spawned[k] ?? 0);
        const tot = sp.reduce((a, x) => a + x, 0) || 1;
        console.log(
          `| ${sd} | ${r.season} | ${tierName(r.tier)} | ${r.points} | ${r.rank}/${r.teams} | ${r.to !== r.tier ? `${tierName(r.tier)}→${tierName(r.to)}` : '—'} | ${r.rewardZero}/${r.rewardArche} | ${r.zero}/${r.arche} | ${r.sorties} | ${sp.map((x) => `${Math.round((x / tot) * 100)}%`).join('/')} (${getRiftTier(tables, 'crack').name} 기준) |`,
        );
      }
    }
  }
}
