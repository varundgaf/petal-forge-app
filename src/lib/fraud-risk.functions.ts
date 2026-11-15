import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { riskLevel, type RiskLevel } from "@/lib/smartlinks/shield";

export type FraudRisk = {
  level: RiskLevel;
  total: number;
  proxy: number;
  bot: number;
  rateLimited: number;
  uniqueVisitors: number;
  topCountries: string[];
};

export const getFraudRisk = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const role = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (role.error || !role.data) throw new Error("Admin access required");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const acc: Record<string, { total: number; proxy: number; bot: number; rate: number; fps: Set<string>; geo: Record<string, number> }> = {};
    for (let from = 0; from < 200_000; from += 1000) {
      const { data, error } = await supabaseAdmin
        .from("traffic_events")
        .select("user_id,ip_fingerprint,country,suspicion_reason")
        .gte("occurred_at", since)
        .range(from, from + 999);
      if (error) throw new Error("Could not load traffic");
      for (const e of data ?? []) {
        const a = (acc[e.user_id] ??= { total: 0, proxy: 0, bot: 0, rate: 0, fps: new Set(), geo: {} });
        a.total++;
        a.fps.add(e.ip_fingerprint);
        if (e.country) a.geo[e.country] = (a.geo[e.country] ?? 0) + 1;
        const r = e.suspicion_reason;
        if (r === "proxy_datacenter" || r === "high_threat_ip") a.proxy++;
        else if (r === "rate_limit") a.rate++;
        else if (r) a.bot++;
      }
      if (!data || data.length < 1000) break;
    }
    const out: Record<string, FraudRisk> = {};
    for (const [id, a] of Object.entries(acc)) {
      out[id] = {
        level: riskLevel(a.total, a.proxy, a.bot, a.rate, a.total ? a.fps.size / a.total : 1),
        total: a.total,
        proxy: a.proxy,
        bot: a.bot,
        rateLimited: a.rate,
        uniqueVisitors: a.fps.size,
        topCountries: Object.entries(a.geo).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([c, n]) => `${c} ${n}`),
      };
    }
    return out;
  });
