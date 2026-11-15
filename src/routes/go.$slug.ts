import { createHash } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { inspectTraffic } from "@/lib/smartlinks/shield";

const missing = () => new Response("SmartLink not found.", { status: 404 });


function getNetwork(value: unknown): { provider_key: string; is_active: boolean } | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (!candidate || typeof candidate !== "object") return null;
  const row = candidate as Record<string, unknown>;
  if (typeof row.provider_key !== "string" || typeof row.is_active !== "boolean") return null;
  return { provider_key: row.provider_key, is_active: row.is_active };
}

export const Route = createFileRoute("/go/$slug")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (!/^[a-z0-9][a-z0-9-]{5,63}$/.test(params.slug)) return missing();
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data: link, error } = await supabaseAdmin
          .from("smart_links")
          .select("id,user_id,destination_url,placement_sub_id,status,networks!inner(provider_key,is_active)")
          .eq("slug", params.slug)
          .eq("status", "active")
          .maybeSingle();
        if (error || !link) return missing();

        const network = getNetwork(link.networks);
        if (!network?.is_active) return missing();

        const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
        const ip = request.headers.get("cf-connecting-ip") || forwarded || "unknown";
        const salt = process.env.SMARTLINK_FINGERPRINT_SECRET;
        if (!salt) return new Response("Service unavailable.", { status: 503 });
        const fingerprint = createHash("sha256").update(`${salt}:${ip}`).digest("hex");
        const userAgent = request.headers.get("user-agent") || "";
        const cf = ((request as unknown as { cf?: Record<string, unknown> }).cf ?? {}) as Record<string, unknown>;
        const shield = inspectTraffic({
          userAgent,
          acceptLanguage: request.headers.get("accept-language"),
          accept: request.headers.get("accept"),
          asn: typeof cf.asn === "number" ? cf.asn : Number(request.headers.get("cf-asn")) || null,
          asOrganization: typeof cf.asOrganization === "string" ? cf.asOrganization : null,
          threatScore: typeof cf.threatScore === "number" ? cf.threatScore : null,
          verifiedBot: (cf.botManagement as { verifiedBot?: boolean } | undefined)?.verifiedBot ?? null,
        });
        const userAgentClass = shield.userAgentClass;
        const since = new Date(Date.now() - 60_000).toISOString();
        const { count } = await supabaseAdmin
          .from("traffic_events")
          .select("id", { count: "exact", head: true })
          .eq("smart_link_id", link.id)
          .eq("ip_fingerprint", fingerprint)
          .gte("occurred_at", since);
        const excessive = (count ?? 0) >= 20;
        const suspicious = shield.block || excessive;
        const reason = shield.reason ?? (excessive ? "rate_limit" : null);

        const referrer = request.headers.get("referer");
        let referrerHost: string | null = null;
        try { referrerHost = referrer ? new URL(referrer).hostname.slice(0, 253) : null; } catch { referrerHost = null; }
        const country = request.headers.get("cf-ipcountry")?.slice(0, 3) || null;
        await supabaseAdmin.from("traffic_events").insert({
          smart_link_id: link.id,
          user_id: link.user_id,
          ip_fingerprint: fingerprint,
          country,
          device: userAgentClass === "bot" ? null : userAgentClass,
          referrer_host: referrerHost,
          user_agent_class: userAgentClass,
          is_suspicious: suspicious,
          suspicion_reason: reason,
        });

        if (excessive) return new Response("Too many requests.", { status: 429, headers: { "Retry-After": "60" } });
        if (shield.block) return new Response("Access denied: proxy, VPN or automated traffic is not permitted.", { status: 403, headers: { "Cache-Control": "no-store" } });
        const { getSmartLinkProvider } = await import("@/lib/smartlinks/adsterra.server");
        const destination = getSmartLinkProvider(network.provider_key).buildRedirectUrl(link.destination_url, link.placement_sub_id);
        return new Response(null, {
          status: 302,
          headers: { Location: destination.toString(), "Cache-Control": "no-store", "Referrer-Policy": "strict-origin-when-cross-origin" },
        });
      },
    },
  },
});