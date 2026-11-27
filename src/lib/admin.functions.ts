import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

async function assertAdmin(ctx: { supabase: any; userId: string }) {
  const { data, error } = await ctx.supabase.rpc("has_role", {
    _user_id: ctx.userId,
    _role: "admin",
  });
  if (error) throw new Error("Authorization check failed");
  if (!data) throw new Error("Forbidden: admin only");
}

async function logAction(
  adminId: string,
  action: string,
  targetType?: string,
  targetId?: string,
  meta?: any,
) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  await supabaseAdmin.from("audit_logs").insert({
    admin_id: adminId,
    action,
    target_type: targetType ?? null,
    target_id: targetId ?? null,
    meta: meta ?? null,
  });
}

// ---------- Bootstrap ----------

export const verifyOrBootstrapAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: already } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    if (already) return { isAdmin: true, bootstrapped: false };

    const bootstrapEmail = process.env.ADMIN_BOOTSTRAP_EMAIL?.toLowerCase().trim();
    if (!bootstrapEmail) return { isAdmin: false, bootstrapped: false };

    const callerEmail = (context.claims.email as string | undefined)?.toLowerCase().trim();
    if (!callerEmail || callerEmail !== bootstrapEmail) {
      return { isAdmin: false, bootstrapped: false };
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Only allow bootstrap if no admin exists yet
    const { count } = await supabaseAdmin
      .from("user_roles")
      .select("*", { count: "exact", head: true })
      .eq("role", "admin");
    if ((count ?? 0) > 0) return { isAdmin: false, bootstrapped: false };

    const { error: insErr } = await supabaseAdmin
      .from("user_roles")
      .insert({ user_id: context.userId, role: "admin" });
    if (insErr) throw new Error(insErr.message);

    await logAction(context.userId, "admin.bootstrap", "user", context.userId, {
      email: callerEmail,
    });
    return { isAdmin: true, bootstrapped: true };
  });

// ---------- Dashboard stats ----------

export const getAdminStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const [
      publishers,
      activePub,
      banned,
      sitesPending,
      sitesActive,
      sitesRejected,
      payPending,
      payPaid,
      revToday,
      revMonth,
      revTotal,
    ] = await Promise.all([
      supabaseAdmin.from("user_roles").select("*", { count: "exact", head: true }).eq("role", "publisher"),
      supabaseAdmin.from("profiles").select("*", { count: "exact", head: true }).eq("status", "active"),
      supabaseAdmin.from("profiles").select("*", { count: "exact", head: true }).eq("status", "banned"),
      supabaseAdmin.from("sites").select("*", { count: "exact", head: true }).eq("status", "pending"),
      supabaseAdmin.from("sites").select("*", { count: "exact", head: true }).eq("status", "active"),
      supabaseAdmin.from("sites").select("*", { count: "exact", head: true }).eq("status", "rejected"),
      supabaseAdmin.from("payments").select("*", { count: "exact", head: true }).eq("status", "pending"),
      supabaseAdmin.from("payments").select("*", { count: "exact", head: true }).eq("status", "paid"),
      supabaseAdmin.from("revenue_events").select("revenue").eq("date", new Date().toISOString().slice(0, 10)),
      supabaseAdmin
        .from("revenue_events")
        .select("revenue")
        .gte("date", new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10)),
      supabaseAdmin.from("revenue_events").select("revenue"),
    ]);

    const sum = (rows: any) =>
      (rows.data as { revenue: number }[] | null)?.reduce((a, r) => a + Number(r.revenue), 0) ?? 0;

    return {
      totalPublishers: publishers.count ?? 0,
      activePublishers: activePub.count ?? 0,
      bannedUsers: banned.count ?? 0,
      pendingWebsites: sitesPending.count ?? 0,
      approvedWebsites: sitesActive.count ?? 0,
      rejectedWebsites: sitesRejected.count ?? 0,
      pendingPayments: payPending.count ?? 0,
      paidPayments: payPaid.count ?? 0,
      todayRevenue: sum(revToday),
      monthRevenue: sum(revMonth),
      totalRevenue: sum(revTotal),
    };
  });

// ---------- Users ----------

export const listUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { search?: string; status?: string; limit?: number }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let q = supabaseAdmin
      .from("profiles")
      .select("id,email,name,company,phone,country,status,publisher_id,revenue_share,min_payout,kyc_status,created_at")
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 100);
    if (data.search) q = q.or(`email.ilike.%${data.search}%,name.ilike.%${data.search}%,company.ilike.%${data.search}%`);
    if (data.status) q = q.eq("status", data.status as any);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

export const getUserDetail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [profile, roles, sites, payments, revenue, activity, notifications, membership, membershipHistory] = await Promise.all([
      supabaseAdmin.from("profiles").select("*").eq("id", data.userId).maybeSingle(),
      supabaseAdmin.from("user_roles").select("role").eq("user_id", data.userId),
      supabaseAdmin.from("sites").select("*").eq("user_id", data.userId).order("created_at", { ascending: false }),
      supabaseAdmin.from("payments").select("*").eq("user_id", data.userId).order("requested_at", { ascending: false }),
      supabaseAdmin.from("revenue_events").select("date,revenue,impressions,clicks").eq("user_id", data.userId).order("date", { ascending: false }).limit(30),
      supabaseAdmin.from("activity_logs").select("*").eq("user_id", data.userId).order("created_at", { ascending: false }).limit(50),
      supabaseAdmin.from("notifications").select("*").eq("user_id", data.userId).order("created_at", { ascending: false }).limit(50),
      supabaseAdmin.from("publisher_payout_memberships").select("*").eq("user_id", data.userId).maybeSingle(),
      supabaseAdmin.from("payout_membership_history").select("*").eq("user_id", data.userId).order("created_at", { ascending: false }).limit(20),
    ]);
    if (profile.error) throw new Error(profile.error.message);
    if (membership.error) throw new Error(membership.error.message);
    if (membershipHistory.error) throw new Error(membershipHistory.error.message);
    const adminIds = [...new Set((membershipHistory.data ?? []).map((row) => row.changed_by))];
    const { data: admins } = adminIds.length
      ? await supabaseAdmin.from("profiles").select("id,email,name").in("id", adminIds)
      : { data: [] };
    const adminMap = new Map((admins ?? []).map((admin) => [admin.id, admin]));
    return {
      profile: profile.data,
      roles: (roles.data ?? []).map((r) => r.role),
      sites: sites.data ?? [],
      payments: payments.data ?? [],
      revenue: revenue.data ?? [],
      activity: activity.data ?? [],
      notifications: notifications.data ?? [],
      membership: membership.data,
      membershipHistory: (membershipHistory.data ?? []).map((row) => ({
        ...row,
        changed_by_profile: adminMap.get(row.changed_by) ?? null,
      })),
    };
  });

const profilePatchSchema = z.object({
  name: z.string().max(120).nullish(),
  company: z.string().max(120).nullish(),
  username: z.string().max(60).nullish(),
  email: z.string().email().nullish(),
  phone: z.string().max(40).nullish(),
  country: z.string().max(60).nullish(),
  language: z.string().max(20).nullish(),
  timezone: z.string().max(60).nullish(),
  currency: z.string().max(10).nullish(),
  tax_id: z.string().max(120).nullish(),
  payment_cycle: z.string().max(20).nullish(),
  payment_method: z.enum(["paypal", "wire", "crypto_btc", "crypto_usdt", "payoneer"]).nullish(),
  payment_email: z.string().max(200).nullish(),
  revenue_share: z.coerce.number().min(0).max(100).nullish(),
  min_payout: z.coerce.number().min(0).nullish(),
  status: z.enum(["active", "suspended", "banned"]).nullish(),
  admin_notes: z.string().max(4000).nullish(),
  kyc_status: z.enum(["unverified", "pending", "verified", "rejected"]).nullish(),
  phone_verified: z.boolean().nullish(),
  email_verified: z.boolean().nullish(),
  website: z.string().max(200).nullish(),
  avatar_url: z.string().max(500).nullish(),
});

export const updateUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId: string; patch: z.infer<typeof profilePatchSchema> }) => ({
    userId: z.string().uuid().parse(d.userId),
    patch: profilePatchSchema.parse(d.patch),
  }))
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const patch: Record<string, unknown> = Object.fromEntries(
      Object.entries(data.patch).filter(([, v]) => v !== undefined && v !== null && v !== ""),
    );
    const { error } = await supabaseAdmin.from("profiles").update(patch as any).eq("id", data.userId);
    if (error) throw new Error(error.message);
    await logAction(context.userId, "user.update", "user", data.userId, patch);
    return { ok: true };
  });

export const setUserStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId: string; status: "active" | "suspended" | "banned" }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("profiles")
      .update({ status: data.status })
      .eq("id", data.userId);
    if (error) throw new Error(error.message);
    await logAction(context.userId, `user.${data.status}`, "user", data.userId);
    return { ok: true };
  });

export const deleteUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    if (data.userId === context.userId) throw new Error("Cannot delete yourself");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.auth.admin.deleteUser(data.userId);
    if (error) throw new Error(error.message);
    await logAction(context.userId, "user.delete", "user", data.userId);
    return { ok: true };
  });

export const resetUserPassword = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId: string; password: string }) => ({
    userId: z.string().uuid().parse(d.userId),
    password: z.string().min(8).max(72).parse(d.password),
  }))
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      password: data.password,
    });
    if (error) throw new Error(error.message);
    await logAction(context.userId, "user.reset_password", "user", data.userId);
    return { ok: true };
  });

export const verifyUserEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      email_confirm: true,
    });
    if (error) throw new Error(error.message);
    await logAction(context.userId, "user.verify_email", "user", data.userId);
    return { ok: true };
  });

// ---------- Sites ----------

export const listSites = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { search?: string; status?: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let q = supabaseAdmin
      .from("sites")
      .select("id,domain,category,status,monthly_visitors,user_id,created_at, profiles!inner(email,name,publisher_id)")
      .order("created_at", { ascending: false })
      .limit(200);
    if (data.search) q = q.ilike("domain", `%${data.search}%`);
    if (data.status) q = q.eq("status", data.status as any);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

export const setSiteStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { siteId: string; status: "active" | "pending" | "paused" | "rejected" }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("sites").update({ status: data.status }).eq("id", data.siteId);
    if (error) throw new Error(error.message);
    await logAction(context.userId, `site.${data.status}`, "site", data.siteId);
    return { ok: true };
  });

export const deleteSite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { siteId: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("sites").delete().eq("id", data.siteId);
    if (error) throw new Error(error.message);
    await logAction(context.userId, "site.delete", "site", data.siteId);
    return { ok: true };
  });

// ---------- Payments ----------

export const listPayments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { search?: string; status?: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let q = supabaseAdmin
      .from("payments")
      .select("*")
      .order("requested_at", { ascending: false })
      .limit(300);
    if (data.status) q = q.eq("status", data.status as any);
    if (data.search)
      q = q.or(`reference_id.ilike.%${data.search}%,destination.ilike.%${data.search}%`);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);

    const ids = [...new Set((rows ?? []).map((r) => r.user_id))];
    let map = new Map<string, { email: string; name: string | null; publisher_id: string | null }>();
    if (ids.length) {
      const { data: profs } = await supabaseAdmin
        .from("profiles")
        .select("id,email,name,publisher_id")
        .in("id", ids);
      map = new Map((profs ?? []).map((p) => [p.id, { email: p.email, name: p.name, publisher_id: p.publisher_id }]));
    }
    let out = (rows ?? []).map((r) => ({ ...r, profiles: map.get(r.user_id) ?? null }));
    if (data.search) {
      // keep server-side matched rows; nothing extra needed
    }
    return out;
  });

export const listPublisherOptions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("profiles")
      .select("id,email,name,publisher_id,payment_method,payment_email")
      .order("email");
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const createPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    user_id: string;
    amount: number;
    method: "paypal" | "wire" | "crypto_btc" | "crypto_usdt" | "payoneer";
    status: "pending" | "processing" | "paid" | "failed" | "approved" | "rejected";
    destination?: string;
    reference_id?: string;
    tx_hash?: string;
    notes?: string;
    requested_at?: string;
  }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (data.status !== "pending") throw new Error("Create an eligible payout before processing or confirming payment");
    const { data: row, error } = await supabaseAdmin.rpc("payment_operate", {
      actor: context.userId, operation: "admin_request_payout",
      d: { user_id: data.user_id, amount: String(data.amount), key: data.reference_id || crypto.randomUUID(), reason: data.notes || "Admin requested eligible weekly payout" },
    });
    if (error) throw new Error(error.message);
    return row;
  });

export const deletePayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { paymentId: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    throw new Error("Financial history cannot be deleted. Reject or reconcile the payment with a documented reason.");
  });


export const updatePayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    paymentId: string;
    status?: "pending" | "processing" | "paid" | "failed" | "approved" | "rejected";
    tx_hash?: string;
    notes?: string;
  }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (data.status === "paid") throw new Error("Confirm the actual transfer in Payment Management before marking paid");
    const operations = { approved: "payment_approve", processing: "payment_release", failed: "payment_failed", rejected: "payment_reject" };
    if (!data.status || !(data.status in operations)) throw new Error("Use audited payment lifecycle controls");
    const { error } = await supabaseAdmin.rpc("payment_operate", {
      actor: context.userId, operation: operations[data.status as keyof typeof operations],
      d: { payment_id: data.paymentId, reason: data.notes || "", key: crypto.randomUUID() },
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// ---------- Audit logs ----------

export const listAuditLogs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { limit?: number }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await supabaseAdmin
      .from("audit_logs")
      .select("*, profiles:admin_id(email,name)")
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 200);
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

// ---------- Dashboard extras ----------

export const getDashboardExtras = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [suspended, tickets, recentActivity, latestUsers] = await Promise.all([
      supabaseAdmin.from("profiles").select("*", { count: "exact", head: true }).eq("status", "suspended"),
      supabaseAdmin.from("support_tickets").select("*", { count: "exact", head: true }).eq("status", "open"),
      supabaseAdmin.from("activity_logs").select("id,action,detail,created_at,user_id").order("created_at", { ascending: false }).limit(12),
      supabaseAdmin.from("profiles").select("id,email,name,publisher_id,created_at").order("created_at", { ascending: false }).limit(8),
    ]);
    return {
      suspendedPublishers: suspended.count ?? 0,
      openTickets: tickets.count ?? 0,
      recentActivity: recentActivity.data ?? [],
      latestUsers: latestUsers.data ?? [],
    };
  });

// ---------- Sites extended ----------

const sitePatchSchema = z.object({
  domain: z.string().max(255).nullish(),
  name: z.string().max(200).nullish(),
  category: z.string().max(80).nullish(),
  language: z.string().max(20).nullish(),
  country: z.string().max(60).nullish(),
  monthly_visitors: z.coerce.number().int().min(0).nullish(),
  status: z.enum(["active", "pending", "paused", "rejected"]).nullish(),
  verification_status: z.string().max(30).nullish(),
  ad_network: z.string().max(60).nullish(),
  rev_share_override: z.coerce.number().min(0).max(100).nullish(),
  admin_notes: z.string().max(4000).nullish(),
});

export const getSite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { siteId: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await supabaseAdmin
      .from("sites").select("*, profiles(email,name,publisher_id)")
      .eq("id", data.siteId).maybeSingle();
    if (error) throw new Error(error.message);
    return row;
  });

export const updateSite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { siteId: string; patch: z.infer<typeof sitePatchSchema> }) => ({
    siteId: z.string().uuid().parse(d.siteId),
    patch: sitePatchSchema.parse(d.patch),
  }))
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const patch: Record<string, unknown> = Object.fromEntries(
      Object.entries(data.patch).filter(([, v]) => v !== undefined && v !== null && v !== ""),
    );
    const { error } = await supabaseAdmin.from("sites").update(patch as any).eq("id", data.siteId);
    if (error) throw new Error(error.message);
    await logAction(context.userId, "site.update", "site", data.siteId, patch);
    return { ok: true };
  });

// ---------- Reports / Revenue ----------

export const listRevenue = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { userId?: string; limit?: number }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let q = supabaseAdmin
      .from("revenue_events")
      .select("id,date,revenue,impressions,pageviews,clicks,cpm,country,user_id,site_id, profiles!inner(email,publisher_id)")
      .order("date", { ascending: false })
      .limit(data.limit ?? 200);
    if (data.userId) q = q.eq("user_id", data.userId);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

export const upsertRevenue = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    id?: string;
    user_id: string;
    site_id?: string | null;
    date: string;
    revenue: number;
    impressions?: number;
    pageviews?: number;
    clicks?: number;
    cpm?: number;
    country?: string | null;
  }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    if (data.user_id === context.userId) {
      throw new Error("Administrators cannot record or modify revenue for their own account.");
    }
    if (!Number.isFinite(data.revenue) || data.revenue < 0) {
      throw new Error("Revenue must be a valid non-negative number.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: targetAdmin } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", data.user_id)
      .eq("role", "admin")
      .maybeSingle();
    if (targetAdmin) {
      throw new Error("Revenue records cannot be assigned to administrator accounts.");
    }
    const row: any = {
      user_id: data.user_id,
      site_id: data.site_id ?? null,
      date: data.date,
      revenue: data.revenue,
      impressions: data.impressions ?? 0,
      pageviews: data.pageviews ?? 0,
      clicks: data.clicks ?? 0,
      cpm: data.cpm ?? 0,
      country: data.country ?? null,
    };
    if (data.id) {
      const { data: existing, error: existingErr } = await supabaseAdmin
        .from("revenue_events")
        .select("user_id")
        .eq("id", data.id)
        .maybeSingle();
      if (existingErr) throw new Error(existingErr.message);
      if (existing?.user_id === context.userId) {
        throw new Error("Administrators cannot modify revenue records for their own account.");
      }
      const { error } = await supabaseAdmin.from("revenue_events").update(row).eq("id", data.id);
      if (error) throw new Error(error.message);
      await logAction(context.userId, "revenue.update", "revenue_event", data.id, row);
    } else {
      const { data: ins, error } = await supabaseAdmin.from("revenue_events").insert(row).select("id").single();
      if (error) throw new Error(error.message);
      await logAction(context.userId, "revenue.create", "revenue_event", ins.id, row);
    }
    return { ok: true };
  });

export const deleteRevenue = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("revenue_events").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    await logAction(context.userId, "revenue.delete", "revenue_event", data.id);
    return { ok: true };
  });

export const bulkImportRevenue = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { rows: Array<{ user_id: string; date: string; revenue: number; impressions?: number; pageviews?: number; clicks?: number; cpm?: number; site_id?: string | null; country?: string | null }> }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    if (!data.rows?.length) return { ok: true, inserted: 0 };
    if (data.rows.some((r) => r.user_id === context.userId)) {
      throw new Error("Administrators cannot import revenue for their own account.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const uniqueUserIds = Array.from(new Set(data.rows.map((r) => r.user_id)));
    const { data: adminTargets } = await supabaseAdmin
      .from("user_roles")
      .select("user_id")
      .in("user_id", uniqueUserIds)
      .eq("role", "admin");
    if (adminTargets && adminTargets.length > 0) {
      throw new Error("Revenue imports cannot target administrator accounts.");
    }
    const clean = data.rows.map((r) => ({
      user_id: r.user_id,
      site_id: r.site_id ?? null,
      date: r.date,
      revenue: Number(r.revenue) || 0,
      impressions: Number(r.impressions ?? 0),
      pageviews: Number(r.pageviews ?? 0),
      clicks: Number(r.clicks ?? 0),
      cpm: Number(r.cpm ?? 0),
      country: r.country ?? null,
    }));
    const { error } = await supabaseAdmin.from("revenue_events").insert(clean);
    if (error) throw new Error(error.message);
    await logAction(context.userId, "revenue.bulk_import", "revenue_event", undefined, { count: clean.length });
    return { ok: true, inserted: clean.length };
  });

// ---------- Notifications (broadcast) ----------

export const listAdminNotifications = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("notifications")
      .select("id,user_id,title,body,kind,scheduled_for,created_at,read_at, profiles(email,publisher_id)")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const createNotification = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { title: string; body: string; kind?: string; audience: "all" | "user"; userId?: string; scheduled_for?: string | null }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let targets: string[] = [];
    if (data.audience === "all") {
      const { data: users } = await supabaseAdmin.from("profiles").select("id");
      targets = (users ?? []).map((u) => u.id);
    } else if (data.userId) {
      targets = [data.userId];
    }
    if (!targets.length) throw new Error("No recipients");
    const rows = targets.map((uid) => ({
      user_id: uid,
      title: data.title,
      body: data.body,
      kind: data.kind ?? "info",
      scheduled_for: data.scheduled_for ?? null,
      created_by: context.userId,
    }));
    const { error } = await supabaseAdmin.from("notifications").insert(rows);
    if (error) throw new Error(error.message);
    await logAction(context.userId, "notification.broadcast", "notification", undefined, {
      audience: data.audience,
      count: rows.length,
      title: data.title,
    });
    return { ok: true, count: rows.length };
  });

export const deleteNotification = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("notifications").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    await logAction(context.userId, "notification.delete", "notification", data.id);
    return { ok: true };
  });

// ---------- Support tickets ----------

export const listTickets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { status?: string; priority?: string; search?: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let q = supabaseAdmin
      .from("support_tickets")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    if (data.status) q = q.eq("status", data.status);
    if (data.priority) q = q.eq("priority", data.priority);
    if (data.search) q = q.ilike("subject", `%${data.search}%`);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    const ids = Array.from(new Set((rows ?? []).map((r: any) => r.user_id)));
    let profilesMap: Record<string, any> = {};
    if (ids.length) {
      const { data: profs } = await supabaseAdmin
        .from("profiles").select("id,email,name,publisher_id").in("id", ids);
      profilesMap = Object.fromEntries((profs ?? []).map((p: any) => [p.id, p]));
    }
    return (rows ?? []).map((r: any) => ({ ...r, profiles: profilesMap[r.user_id] ?? null }));
  });

export const getTicket = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [ticket, messages] = await Promise.all([
      supabaseAdmin.from("support_tickets").select("*").eq("id", data.id).maybeSingle(),
      supabaseAdmin.from("ticket_messages").select("*").eq("ticket_id", data.id).order("created_at"),
    ]);
    if (ticket.error) throw new Error(ticket.error.message);
    let profile: any = null;
    if (ticket.data) {
      const { data: prof } = await supabaseAdmin
        .from("profiles").select("id,email,name,publisher_id").eq("id", ticket.data.user_id).maybeSingle();
      profile = prof;
    }
    return {
      ticket: ticket.data ? { ...ticket.data, profiles: profile } : null,
      messages: messages.data ?? [],
    };
  });

export const updateTicket = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string; status?: string; priority?: string; internal_notes?: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const patch: any = {};
    if (data.status) patch.status = data.status;
    if (data.priority) patch.priority = data.priority;
    if (data.internal_notes !== undefined) patch.internal_notes = data.internal_notes;
    const { error } = await supabaseAdmin.from("support_tickets").update(patch).eq("id", data.id);
    if (error) throw new Error(error.message);
    await logAction(context.userId, "ticket.update", "ticket", data.id, patch);
    return { ok: true };
  });

export const replyTicket = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { ticketId: string; body: string; attachment_url?: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("ticket_messages").insert({
      ticket_id: data.ticketId,
      author_id: context.userId,
      is_admin: true,
      body: data.body,
      attachment_url: data.attachment_url ?? null,
    });
    if (error) throw new Error(error.message);
    await logAction(context.userId, "ticket.reply", "ticket", data.ticketId);
    return { ok: true };
  });

// ---------- CMS ----------

export const listCms = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("cms_content").select("*").order("key");
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const saveCms = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { key: string; value: any; published?: boolean }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("cms_content").upsert({
      key: data.key,
      value: data.value,
      published: data.published ?? true,
      updated_by: context.userId,
      updated_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
    await logAction(context.userId, "cms.save", "cms", data.key, { key: data.key });
    return { ok: true };
  });

// ---------- Platform settings ----------

export const listSettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("platform_settings").select("*").order("key");
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const saveSetting = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { key: string; value: any }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("platform_settings").upsert({
      key: data.key,
      value: data.value,
      updated_by: context.userId,
      updated_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
    await logAction(context.userId, "settings.save", "settings", data.key);
    return { ok: true };
  });

// ---------- Global search ----------

export const globalSearch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { q: string }) => d)
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const q = (data.q ?? "").trim();
    if (!q) return { users: [], sites: [], payments: [], tickets: [] };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [users, sites, payments, tickets] = await Promise.all([
      supabaseAdmin.from("profiles").select("id,email,name,publisher_id,status")
        .or(`email.ilike.%${q}%,name.ilike.%${q}%,company.ilike.%${q}%,publisher_id.ilike.%${q}%`).limit(10),
      supabaseAdmin.from("sites").select("id,domain,name,status,user_id").ilike("domain", `%${q}%`).limit(10),
      supabaseAdmin.from("payments").select("id,amount,status,reference_id,user_id")
        .or(`reference_id.ilike.%${q}%,destination.ilike.%${q}%`).limit(10),
      supabaseAdmin.from("support_tickets").select("id,subject,status,priority,user_id").ilike("subject", `%${q}%`).limit(10),
    ]);
    return {
      users: users.data ?? [],
      sites: sites.data ?? [],
      payments: payments.data ?? [],
      tickets: tickets.data ?? [],
    };
  });
