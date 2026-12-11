/**
 * planAssistantBuild.ts — 把「規劃」分頁畫面上的路線（RouteResult）轉成 AI 助理的資料
 * （PlanAssistantData）。只在瀏覽器用；伺服器只看清理過的 PlanAssistantData。
 *
 * 每個數字都直接取自路線本身，跟畫面上的算法一樣：分鐘用 legMinutes、時間用 taipeiClock、
 * 總票價用 routeTotalFare（有一段沒票價就不給）、分頁用 groupRoutes 的順序。
 */
import type { RouteResult } from './api';
import { groupRoutes, legKind, legMinutes, routeTotalFare, taipeiClock, type RouteCategory } from './journeyGroups';
import type { PlanAssistantData, PlanAssistantLeg, PlanAssistantRoute } from './planAssistant';

export interface PlanAssistantInput {
  origin: string;
  destination: string;
  /** null = 還沒查；[] = 查過但沒有路線 */
  results: readonly RouteResult[] | null;
  /** 畫面上打開的分頁 */
  tab?: RouteCategory;
  /** 查詢時的台北 HH:MM */
  searchedAt?: string;
  preference: 'fast' | 'cheap';
}

export function buildPlanAssistantData(input: PlanAssistantInput): PlanAssistantData {
  const data: PlanAssistantData = {
    origin: input.origin,
    destination: input.destination,
    preference: input.preference,
    routes: [],
    ...(input.searchedAt && { searchedAt: input.searchedAt }),
  };
  const results = input.results;
  if (!results) return data;
  if (!results.length) return { ...data, noRoutes: true };
  const groups = groupRoutes(results);
  for (const g of groups) {
    g.indexes.forEach((i, pos) => {
      const r = results[i];
      const legs: PlanAssistantLeg[] = r.legs.map((l) => {
        const leg: PlanAssistantLeg = { kind: legKind(l.mode) };
        const min = legMinutes(l);
        const dep = taipeiClock(l.departTime);
        const arr = taipeiClock(l.arriveTime);
        if (l.lineName) leg.line = l.lineName;
        if (l.fromName) leg.from = l.fromName;
        if (l.toName) leg.to = l.toName;
        if (dep) leg.dep = dep;
        if (arr) leg.arr = arr;
        if (min != null) leg.min = min;
        if (l.headsign) leg.headsign = l.headsign;
        if (l.fare != null && Number.isInteger(l.fare)) leg.fare = l.fare;
        return leg;
      });
      const route: PlanAssistantRoute = { tab: g.key, n: pos + 1, transfers: r.transfers, legs };
      if (r.travelTimeSec > 0) route.travelMin = Math.round(r.travelTimeSec / 60);
      const start = taipeiClock(r.startTime);
      const end = taipeiClock(r.endTime);
      if (start) route.start = start;
      if (end) route.end = end;
      const fare = routeTotalFare(r);
      if (fare != null) route.fare = fare;
      data.routes.push(route);
    });
  }
  const tab = input.tab && groups.some((g) => g.key === input.tab) ? input.tab : undefined;
  if (tab) data.tab = tab;
  return data;
}
