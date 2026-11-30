import React, { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';

import { AppText } from '@/components/ui/AppText';
import { Chip, StatusDot } from '@/components/ui/Bits';
import { EmptyState } from '@/components/ui/EmptyState';
import { FadeInView } from '@/components/ui/FadeInView';
import { FormField } from '@/components/ui/FormField';
import { NeonButton } from '@/components/ui/NeonButton';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { Screen } from '@/components/ui/Screen';
import { StartHere } from '@/components/nova/StartHere';
import type { CloudCatalogService, CloudLead } from '@/lib/cloud/types';
import { formatRelative } from '@/lib/time';
import { useCloud } from '@/store/cloud-store';
import { colors, fonts, radius, spacing } from '@/theme';

function relativeFromIso(iso: string | null): string {
  if (!iso) return 'never';
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? formatRelative(parsed) : 'unknown';
}

function money(cents: number | null): string {
  if (cents === null) return 'not priced';
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

function wholeMoney(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString('en-US')}`;
}

/** A ratio is null when its denominator is zero; never show a confident 0%. */
function pctOrDash(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

const CRITERIA: { key: string; label: string }[] = [
  { key: 'outdated_site', label: 'Outdated site' },
  { key: 'unanswered_reviews', label: 'Unanswered reviews' },
  { key: 'no_ai_offer', label: 'No booking / AI' },
];

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <View style={{ width: '47%', gap: 2 }}>
      <AppText variant="title" style={{ fontSize: 20, color: tone ?? colors.text }}>
        {value}
      </AppText>
      <AppText variant="micro" style={{ letterSpacing: 0.5 }}>
        {label}
      </AppText>
    </View>
  );
}

function scoreTone(score: number | null): string {
  if (score === null) return colors.textDim;
  if (score >= 80) return colors.success;
  if (score >= 60) return colors.cyan;
  if (score >= 40) return colors.amber;
  return colors.danger;
}

function confidenceLabel(value: number | string | null): string {
  const pct = Math.round(Number(value) * 100);
  if (!Number.isFinite(pct)) return 'NOT STORED';
  return `${pct}% · ${pct >= 70 ? 'HIGH' : pct >= 40 ? 'MEDIUM' : 'LOW'}`;
}

function leadTone(status: CloudLead['status']): string {
  switch (status) {
    case 'qualified':
      return colors.success;
    case 'researched':
      return colors.cyan;
    case 'rejected':
      return colors.danger;
    case 'archived':
      return colors.textDim;
    default:
      return colors.violetBright;
  }
}

function CatalogRow({
  service,
  draft,
  onChange,
  onSave,
  saving,
}: {
  service: CloudCatalogService;
  draft: string;
  onChange: (value: string) => void;
  onSave: () => void;
  saving: boolean;
}) {
  return (
    <View
      style={{
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.md,
        borderTopWidth: 1,
        borderTopColor: colors.hairline,
        gap: spacing.sm,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <AppText variant="bodyStrong" style={{ flex: 1, fontSize: 13.5 }} numberOfLines={1}>
          {service.name}
        </AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs + 2 }}>
          <StatusDot color={service.enabled ? colors.success : colors.textDim} size={5} />
          <AppText
            variant="micro"
            style={{ color: service.enabled ? colors.success : colors.textDim }}
          >
            {service.enabled ? 'ENABLED' : 'OFF'}
          </AppText>
        </View>
      </View>

      <AppText variant="micro" style={{ letterSpacing: 0.3, color: colors.textDim }}>
        {`${service.delivery_days} DAYS · ${service.revisions} REVISION(S) · ${money(
          service.price_cents,
        ).toUpperCase()}`}
      </AppText>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <View style={{ flex: 1 }}>
          <TextInput
            value={draft}
            onChangeText={onChange}
            placeholder="Price in USD"
            placeholderTextColor={colors.textDim}
            keyboardType="decimal-pad"
            maxLength={9}
            style={{
              color: colors.text,
              fontFamily: fonts.body,
              fontSize: 14,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm + 2,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: colors.panelBorder,
              backgroundColor: 'rgba(10, 14, 28, 0.9)',
            }}
          />
        </View>
        <Pressable
          onPress={onSave}
          disabled={saving}
          style={({ pressed }) => ({
            opacity: saving ? 0.5 : pressed ? 0.7 : 1,
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.sm + 2,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: `${colors.violet}55`,
            backgroundColor: 'rgba(139, 92, 246, 0.12)',
          })}
        >
          <AppText variant="micro" style={{ color: colors.violetBright }}>
            SAVE & ENABLE
          </AppText>
        </Pressable>
      </View>
    </View>
  );
}

export default function CompanyScreen() {
  const cloud = useCloud();
  const router = useRouter();

  const [query, setQuery] = useState('');
  const [leadCount, setLeadCount] = useState('100');
  const [leadQuery, setLeadQuery] = useState('');
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  // null means "not edited yet", so the stored value shows and a refresh wins.
  const [industriesDraft, setIndustriesDraft] = useState<string | null>(null);
  const [geographyDraft, setGeographyDraft] = useState<string | null>(null);
  const [capDraft, setCapDraft] = useState<string | null>(null);
  const [thresholdDraft, setThresholdDraft] = useState<string | null>(null);
  const [queryDraft, setQueryDraft] = useState<string | null>(null);

  // Phase 0 compliance footer. The gate refuses every cold email without both
  // parts, so these are the first fields the screen warns about.
  const [senderDraft, setSenderDraft] = useState<string | null>(null);
  const [postalDraft, setPostalDraft] = useState<string | null>(null);
  const [replyToDraft, setReplyToDraft] = useState<string | null>(null);

  const settings = cloud.health?.settings;
  const discoveryEnabled = settings?.discovery_enabled ?? false;
  const cap = settings?.daily_lead_cap ?? 0;
  const threshold = settings?.score_threshold ?? 70;
  const lastRun = cloud.discoveryRuns[0] ?? null;

  // Profit Engine: what the owner asked for, and what actually happened.
  const metrics = cloud.metrics;
  const criteria = settings?.lead_criteria ?? CRITERIA.map((item) => item.key);
  // The engine runs discovery and writes drafts; auto-send is a separate switch
  // the database refuses to arm until the controlled-sending gate is met, so it
  // must not be part of "the engine is on".
  const engineOn =
    discoveryEnabled && (settings?.autonomy_mode ?? 'paused') !== 'paused';
  const engineQuery = queryDraft ?? (settings?.discovery_query ?? '');
  const costPerDeal =
    metrics && metrics.deals_won_week > 0
      ? Math.round(metrics.cost_cents_week / metrics.deals_won_week)
      : null;

  const autoSend = settings?.auto_send_outreach ?? false;
  const emailOn = settings?.email_enabled ?? false;
  const productionOn = settings?.production_enabled ?? false;
  const mode = settings?.autonomy_mode ?? 'paused';
  const pipelineArmed = autoSend && emailOn && productionOn && discoveryEnabled && mode === 'full';

  const leadTarget = Math.max(
    0,
    Math.min(200, Number.parseInt(leadCount, 10) || 0),
  );
  const leadsToday = cloud.loopSnapshot?.counts.leadsToday ?? null;

  const senderText = senderDraft ?? (settings?.sender_name ?? '');
  const postalText = postalDraft ?? (settings?.postal_address ?? '');
  const replyToText = replyToDraft ?? (settings?.reply_to ?? '');
  const footerReady =
    Boolean((settings?.sender_name ?? '').trim()) && Boolean((settings?.postal_address ?? '').trim());

  const industriesText = industriesDraft ?? (settings?.industries ?? []).join(', ');
  const geographyText = geographyDraft ?? (settings?.geography ?? []).join(', ');
  const capText = capDraft ?? String(cap);
  const thresholdText = thresholdDraft ?? String(threshold);

  const parseList = (value: string): string[] => {
    const seen = new Set<string>();
    const items: string[] = [];
    for (const raw of value.split(',')) {
      const item = raw.trim().replace(/\s+/g, ' ').slice(0, 60);
      if (!item) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
      if (items.length >= 8) break;
    }
    return items;
  };

  const saveDiscoverySettings = async () => {
    const capValue = Number.parseInt(capText, 10);
    const thresholdValue = Number.parseInt(thresholdText, 10);

    const result = await cloud.updateSettings({
      industries: parseList(industriesText),
      geography: parseList(geographyText),
      daily_lead_cap: Number.isFinite(capValue) ? Math.max(0, Math.min(200, capValue)) : cap,
      score_threshold: Number.isFinite(thresholdValue)
        ? Math.max(0, Math.min(100, thresholdValue))
        : threshold,
    });

    if (result.ok) {
      setIndustriesDraft(null);
      setGeographyDraft(null);
      setCapDraft(null);
      setThresholdDraft(null);
    }
  };

  const saveCompliance = async () => {
    const result = await cloud.updateSettings({
      sender_name: senderText.trim() || null,
      postal_address: postalText.trim() || null,
      reply_to: replyToText.trim().toLowerCase() || null,
    });

    if (result.ok) {
      setSenderDraft(null);
      setPostalDraft(null);
      setReplyToDraft(null);
    }
  };

  const setCap = (value: number) => {
    const next = Math.max(1, Math.min(200, Math.round(value)));
    setCapDraft(null);
    void cloud.updateSettings({ daily_lead_cap: next });
  };

  const setThresholdValue = (value: number) => {
    setThresholdDraft(null);
    void cloud.updateSettings({ score_threshold: Math.max(0, Math.min(100, Math.round(value))) });
  };

  const toggleCriterion = (criterion: string) => {
    const next = criteria.includes(criterion)
      ? criteria.filter((item) => item !== criterion)
      : [...criteria, criterion];
    void cloud.updateSettings({ lead_criteria: next });
  };

  const saveEngineQuery = () => {
    const value = engineQuery.trim();
    setQueryDraft(null);
    void cloud.updateSettings({ discovery_query: value.length > 0 ? value.slice(0, 200) : null });
  };

  // Start leaves the cap alone unless it is unusable; stop closes both switches
  // and pauses the mode, so nothing is sent while the engine is off. Auto-send
  // is deliberately not armed here: the database refuses an early arming, and a
  // refused setting would take discovery and email down with it.
  const startEngine = async () => {
    await cloud.updateSettings({
      discovery_enabled: true,
      email_enabled: true,
      production_enabled: true,
      ...(cap < 1 ? { daily_lead_cap: 100 } : {}),
    });
    await cloud.setMode('full');
  };

  const stopEngine = async () => {
    await cloud.updateSettings({ discovery_enabled: false, auto_send_outreach: false });
    await cloud.setMode('paused');
  };

  const addLeads = async () => {
    if (leadTarget < 1) return;
    await cloud.requestLeads(leadTarget, leadQuery.trim() || undefined);
  };

  const savePrice = async (service: CloudCatalogService) => {
    const draft = prices[service.id];
    const value = Number.parseFloat(draft ?? '');
    if (!Number.isFinite(value) || value < 0) {
      return;
    }
    setSavingId(service.id);
    await cloud.setCatalogPrice(service.id, Math.round(value * 100), service.delivery_days);
    setSavingId(null);
  };

  if (!cloud.session) {
    return (
      <Screen eyebrow="Nova OS" title="Company" subtitle="Discovery, catalog and leads.">
        <Panel accent={colors.amber}>
          <EmptyState
            icon="lock-closed-outline"
            title="Sign in to the cloud"
            body="Discovery runs on the worker, not on this phone. Sign in on the Cloud screen to reach the queue, the catalog and the leads."
            actionLabel="Open cloud"
            onAction={() => router.push('/cloud')}
          />
        </Panel>
      </Screen>
    );
  }

  return (
    <Screen
      eyebrow="Nova OS"
      title="Company"
      subtitle="Local Reach Workshop · discovery to pipeline."
    >
      <FadeInView>
        <StartHere
          signedIn={Boolean(cloud.session)}
          pricedServices={cloud.catalog.filter((service) => service.enabled).length}
          discoveryEnabled={discoveryEnabled}
          autoSend={autoSend}
          mode={mode}
          leads={cloud.leads.length}
          dealsWon={metrics?.deals_won_week ?? 0}
          running={cloud.busy === 'worker'}
          starting={cloud.busy === 'settings'}
          onStart={() => void cloud.armPipeline()}
          onRunCycle={() => void cloud.runCompanyCycle()}
          onOpen={(route) => router.push(route)}
        />
      </FadeInView>

      <FadeInView delay={10} style={{ marginTop: spacing.lg }}>
        <Panel accent={colors.cyan} style={{ gap: spacing.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <StatusDot color={colors.cyan} size={7} />
            <AppText variant="heading">ADD LEADS</AppText>
            <AppText variant="micro" style={{ flex: 1, textAlign: 'right' }}>
              {leadsToday === null
                ? 'CAP FROM CLOUD'
                : `${leadsToday} TODAY · CAP ${cap}`}
            </AppText>
          </View>

          <AppText variant="caption">
            Ask for a number of leads and NOVA does the setup: discovery is armed, today&apos;s lead
            cap becomes that number, and one search run is queued per twenty leads. Each run uses a
            different real query, because one query returns the same results and duplicates are
            skipped. Only businesses your search provider actually returned are kept, researched and
            scored.
          </AppText>

          <FormField
            label="Leads to add"
            placeholder="100"
            value={leadCount}
            onChangeText={setLeadCount}
            keyboardType="number-pad"
            maxLength={3}
            hint="1 to 200. This is also the new daily cap."
          />

          <FormField
            label="Search (optional)"
            placeholder="dentists in Leeds"
            value={leadQuery}
            onChangeText={setLeadQuery}
            autoCapitalize="none"
            maxLength={160}
            hint="Leave empty to use your industries and areas."
          />

          <NeonButton
            label={leadTarget > 0 ? `Add ${leadTarget} leads` : 'Add leads'}
            icon="add-circle-outline"
            onPress={() => void addLeads()}
            loading={cloud.busy === 'discovery'}
            disabled={leadTarget < 1}
          />

          {cloud.lastError ? (
            <AppText variant="micro" style={{ color: colors.danger, letterSpacing: 0 }}>
              {cloud.lastError}
            </AppText>
          ) : cloud.lastMessage ? (
            <AppText variant="micro" style={{ color: colors.textMuted, letterSpacing: 0 }}>
              {cloud.lastMessage}
            </AppText>
          ) : null}

          <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
            LEADS IN THE REGISTER · {cloud.leads.length}
            {leadsToday !== null ? ` · KEPT TODAY ${leadsToday}` : ''}
          </AppText>
        </Panel>
      </FadeInView>

      <FadeInView delay={15} style={{ marginTop: spacing.lg }}>
        <Panel accent={pipelineArmed ? colors.success : colors.violet} style={{ gap: spacing.sm }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <StatusDot color={pipelineArmed ? colors.success : colors.violet} size={7} />
            <AppText variant="heading">AUTOPILOT PIPELINE</AppText>
            <AppText variant="micro" style={{ flex: 1, textAlign: 'right' }}>
              {pipelineArmed ? 'ARMED' : autoSend ? 'PART ARMED' : 'MANUAL'}
            </AppText>
          </View>

          <AppText variant="caption">
            One chain, run by the worker every five minutes while the phone is closed: keep 10 new
            leads → write and send 10 cold emails naming the service and the thing that is actually
            wrong with the site → read the replies → put the offer in writing with an acceptance link
            → open Stripe checkout and email the payment link → generate the files, pass QA and email
            the delivery. Each stage keeps its own gate; nothing is skipped to keep the chain moving.
          </AppText>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs + 2 }}>
            <Chip label={`Leads ${cap}/day`} color={colors.cyan} />
            <Chip
              label={`Email ${settings?.daily_email_cap ?? 0}/day`}
              color={emailOn ? colors.emerald : colors.textDim}
            />
            <Chip
              label={autoSend ? 'Auto-send on' : 'Approval needed'}
              color={autoSend ? colors.emerald : colors.amber}
            />
            <Chip label={`Mode ${mode}`} color={colors.violet} />
          </View>

                      <NeonButton
            label={pipelineArmed ? 'Disarm auto-send' : 'Quick start · 10 a day'}
            icon={pipelineArmed ? 'pause-outline' : 'flash-outline'}
            variant={pipelineArmed ? 'ghost' : 'solid'}
            onPress={() =>
              void (pipelineArmed ? cloud.setAutoSend(false) : cloud.armPipeline())
            }
            loading={cloud.busy === 'settings'}
          />

          <AppText variant="micro" style={{ letterSpacing: 0.3, color: colors.textDim }}>
            NEEDS: A PRICED SERVICE IN THE CATALOG, A VERIFIED SENDING ACCOUNT, AGENTMAIL ON, AND
            STRIPE WITH ITS WEBHOOK FOR THE PAYMENT LINK. A QUOTE IS NEVER SENT FOR A SERVICE WITH NO
            PRICE.
          </AppText>

          {cloud.lastMessage ? (
            <AppText variant="micro" style={{ color: colors.textMuted, letterSpacing: 0 }}>
              {cloud.lastMessage}
            </AppText>
          ) : null}
        </Panel>
      </FadeInView>

      <FadeInView delay={18} style={{ marginTop: spacing.lg }}>
        <Panel accent={engineOn ? colors.success : colors.violet} style={{ gap: spacing.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <StatusDot color={engineOn ? colors.success : colors.violet} size={7} />
            <AppText variant="heading">PROFIT ENGINE</AppText>
            <AppText variant="micro" style={{ flex: 1, textAlign: 'right' }}>
              {engineOn ? 'RUNNING' : 'STOPPED'}
            </AppText>
          </View>

          <AppText variant="caption">
            Find real businesses that match your criteria → keep the ones scoring {threshold}/100 or
            more → email the flaw the research found → read the reply → put the offer in writing →
            Stripe → deliver. It fills today&apos;s cap of {cap} leads, then sleeps until the next UTC
            day.
          </AppText>

          <AppText variant="micro" style={{ letterSpacing: 0.3, color: colors.textDim }}>
            THIS RUNS WITH YOUR OWN CAPS AND SETTINGS. “QUICK START · 10 A DAY” ABOVE IS THE SAME
            ENGINE WITH BOTH CAPS SET TO 10. START IT IN ONE PLACE ONLY.
          </AppText>

          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <NeonButton
                label={engineOn ? 'Stop engine' : 'Start engine'}
                icon={engineOn ? 'pause-outline' : 'play-outline'}
                variant={engineOn ? 'ghost' : 'solid'}
                onPress={() => void (engineOn ? stopEngine() : startEngine())}
                loading={cloud.busy === 'settings'}
              />
            </View>
            <View style={{ flex: 1 }}>
              <NeonButton
                label="Run one cycle"
                icon="flash-outline"
                variant="ghost"
                onPress={() => void cloud.runCompanyCycle()}
                loading={cloud.busy === 'worker'}
              />
            </View>
          </View>

          <AppText variant="micro" style={{ letterSpacing: 0.6 }}>
            {`DAILY LEAD CAP · ${cap}`}
          </AppText>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Chip label="−10" onPress={() => setCap(cap - 10)} />
            <Chip label="−1" onPress={() => setCap(cap - 1)} />
            <View style={{ minWidth: 46 }}>
              <AppText variant="title" style={{ fontSize: 20, textAlign: 'center' }}>
                {cap}
              </AppText>
            </View>
            <Chip label="+1" onPress={() => setCap(cap + 1)} />
            <Chip label="+10" onPress={() => setCap(cap + 10)} />
          </View>

          <AppText variant="micro" style={{ letterSpacing: 0.6 }}>
            {`QUALIFICATION THRESHOLD · ${threshold}`}
          </AppText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs + 2 }}>
            {[50, 60, 70, 80, 90].map((value) => (
              <Chip
                key={value}
                label={String(value)}
                active={threshold === value}
                onPress={() => setThresholdValue(value)}
              />
            ))}
          </View>

          <AppText variant="micro" style={{ letterSpacing: 0.6 }}>
            LOOK FOR · SHAPES THE SEARCH AND THE SCORE
          </AppText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs + 2 }}>
            {CRITERIA.map((item) => (
              <Chip
                key={item.key}
                label={item.label}
                active={criteria.includes(item.key)}
                onPress={() => toggleCriterion(item.key)}
              />
            ))}
          </View>

          <FormField
            label="Search focus (optional)"
            placeholder="dentists in Leeds with no online booking"
            value={engineQuery}
            onChangeText={setQueryDraft}
            autoCapitalize="none"
            maxLength={200}
            hint="Replaces the industry and area seed. Criteria still shape the query."
          />
          <NeonButton
            label="Save search focus"
            icon="save-outline"
            variant="ghost"
            onPress={saveEngineQuery}
            loading={cloud.busy === 'settings'}
          />

          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              gap: spacing.md,
              paddingTop: spacing.md,
              borderTopWidth: 1,
              borderTopColor: colors.hairline,
            }}
          >
            <Metric label="LEADS TODAY" value={metrics ? String(metrics.leads_today) : '—'} />
            <Metric
              label={`LEADS · 7 DAYS · ${metrics?.qualified_total ?? 0} QUALIFIED`}
              value={metrics ? String(metrics.leads_week) : '—'}
            />
            <Metric label="EMAILS SENT · 7 DAYS" value={metrics ? String(metrics.emails_sent_week) : '—'} />
            <Metric label="REPLIES · 7 DAYS" value={metrics ? String(metrics.replies_week) : '—'} />
            <Metric
              label="DEALS CLOSED · 7 DAYS"
              value={metrics ? String(metrics.deals_won_week) : '—'}
              tone={metrics && metrics.deals_won_week > 0 ? colors.success : undefined}
            />
            <Metric
              label="REVENUE · 7 DAYS"
              value={metrics ? wholeMoney(metrics.revenue_cents_week) : '—'}
              tone={metrics && metrics.revenue_cents_week > 0 ? colors.success : undefined}
            />
            <Metric
              label="REVENUE · ALL TIME"
              value={metrics ? wholeMoney(metrics.revenue_cents_total) : '—'}
            />
            <Metric
              label="COST PER CLOSED DEAL"
              value={costPerDeal === null ? '—' : wholeMoney(costPerDeal)}
              tone={costPerDeal !== null && costPerDeal <= 5000 ? colors.emerald : undefined}
            />
          </View>

          <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
            {`REPLY ${pctOrDash(metrics?.reply_rate ?? null)} · CLOSE ${pctOrDash(
              metrics?.close_rate ?? null,
            )} · QUOTE→PAID ${pctOrDash(metrics?.quote_close_rate ?? null)}`}
          </AppText>

          <AppText variant="micro" style={{ letterSpacing: 0.3, color: colors.textDim }}>
            NUMBERS ARE COUNTS OVER REAL ROWS: PAID ORDERS FOR REVENUE, EXPENSES FOR COST, SENT
            MESSAGES FOR EMAILS. A DASH MEANS NOTHING TO DIVIDE YET, NOT 0%. THE UNANSWERED-REVIEWS
            CRITERION STAYS UNKNOWN UNTIL A GOOGLE PLACES KEY IS SET; IT IS NEVER GUESSED.
          </AppText>
        </Panel>
      </FadeInView>

      <FadeInView delay={20} style={{ marginTop: spacing.lg }}>
        <Panel accent={discoveryEnabled ? colors.success : colors.amber}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <StatusDot color={discoveryEnabled ? colors.success : colors.amber} size={7} />
            <AppText variant="heading">
              {discoveryEnabled ? 'DISCOVERY ARMED' : 'DISCOVERY OFF'}
            </AppText>
          </View>
          <AppText variant="caption" style={{ marginTop: spacing.sm }}>
            {discoveryEnabled
              ? `ATLAS will keep real businesses it finds. Daily cap ${cap}, qualification threshold ${threshold}.`
              : 'Nothing is searched until you arm discovery. Scores and the worker stay available.'}
          </AppText>

          <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
            <View style={{ flex: 1 }}>
              <NeonButton
                label={discoveryEnabled ? 'Disarm' : 'Arm discovery'}
                icon={discoveryEnabled ? 'pause-outline' : 'play-outline'}
                variant={discoveryEnabled ? 'ghost' : 'solid'}
                onPress={() => void cloud.setDiscoveryEnabled(!discoveryEnabled)}
                loading={cloud.busy === 'settings'}
              />
            </View>
            <View style={{ flex: 1 }}>
              <NeonButton
                label="Outreach"
                icon="mail-outline"
                variant="ghost"
                onPress={() => router.push('/outreach')}
              />
            </View>
          </View>

          <AppText variant="micro" style={{ letterSpacing: 0.3, color: colors.textDim }}>
            PIPELINE, OUTREACH, QUOTES, FINANCE, STUDIO AND DELIVERY ARE ONE TAP AWAY IN THE START
            HERE CARD ABOVE, OR IN THE MENU TAB.
          </AppText>
        </Panel>
      </FadeInView>

      <FadeInView delay={30} style={{ marginTop: spacing.xxl }}>
        <SectionHeader label="Discovery settings" />
        <Panel style={{ gap: spacing.md }}>
          <AppText variant="caption">
            ATLAS searches these industries in these areas and keeps what it finds. Leave a field
            empty and the run falls back to a generic small-business query.
          </AppText>

          <FormField
            label="Industries"
            placeholder="dentists, plumbers, cafes"
            value={industriesText}
            onChangeText={setIndustriesDraft}
            autoCapitalize="none"
            maxLength={240}
            hint="Comma separated, up to 8. The first one shapes the search query."
          />

          <FormField
            label="Areas"
            placeholder="Leeds, Bradford"
            value={geographyText}
            onChangeText={setGeographyDraft}
            autoCapitalize="words"
            maxLength={160}
            hint="Comma separated, up to 8. The first one is used in the query."
          />

          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <FormField
                label="Daily lead cap"
                placeholder="20"
                value={capText}
                onChangeText={setCapDraft}
                keyboardType="number-pad"
                maxLength={3}
                hint="0 pauses keeping new leads."
              />
            </View>
            <View style={{ flex: 1 }}>
              <FormField
                label="Score threshold"
                placeholder="70"
                value={thresholdText}
                onChangeText={setThresholdDraft}
                keyboardType="number-pad"
                maxLength={3}
                hint="At or above this, a lead qualifies."
              />
            </View>
          </View>

          <NeonButton
            label="Save settings"
            icon="save-outline"
            onPress={() => void saveDiscoverySettings()}
            loading={cloud.busy === 'settings'}
          />
        </Panel>
      </FadeInView>

      <FadeInView delay={35} style={{ marginTop: spacing.xxl }}>
        <SectionHeader label="Compliance footer" />
        <Panel accent={footerReady ? colors.success : colors.amber} style={{ gap: spacing.md }}>
          <AppText variant="caption">
            Every cold email ends with the sender's name and a real postal address. The server adds
            them at send time, so a draft never carries them. Until both are filled in, the send gate
            refuses every outreach email.
          </AppText>

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <StatusDot color={footerReady ? colors.success : colors.amber} size={6} />
            <AppText
              variant="micro"
              style={{
                flex: 1,
                letterSpacing: 0.3,
                color: footerReady ? colors.success : colors.amber,
              }}
            >
              {footerReady
                ? 'FOOTER COMPLETE · COLD EMAIL MAY PASS THE GATE'
                : 'FOOTER INCOMPLETE · COLD EMAIL IS BLOCKED'}
            </AppText>
          </View>

          <FormField
            label="Sender name"
            placeholder="Sam Owner"
            value={senderText}
            onChangeText={setSenderDraft}
            autoCapitalize="words"
            maxLength={80}
            hint="The person the email is from. Required."
          />

          <FormField
            label="Postal address"
            placeholder="1 High Street, Leeds LS1 1AA"
            value={postalText}
            onChangeText={setPostalDraft}
            multiline
            maxLength={240}
            hint="A real mailing address. Required by law in the US and shown in every email."
          />

          <FormField
            label="Reply-to (optional)"
            placeholder="you@yourdomain.com"
            value={replyToText}
            onChangeText={setReplyToDraft}
            keyboardType="email-address"
            autoCapitalize="none"
            maxLength={160}
            hint="Answers and the List-Unsubscribe header go here. Empty means the sending inbox."
          />

          <NeonButton
            label="Save footer"
            icon="save-outline"
            onPress={() => void saveCompliance()}
            loading={cloud.busy === 'settings'}
          />
        </Panel>
      </FadeInView>

      <FadeInView delay={40} style={{ marginTop: spacing.xxl }}>
        <SectionHeader label="Run discovery" />
        <Panel style={{ gap: spacing.md }}>
          <AppText variant="caption">
            ATLAS searches public web results, keeps businesses it can name and reach, then researches
            one public page each and scores them. It needs a search provider configured in Supabase
            function secrets: `SEARCH_PROVIDER` plus `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY`.
          </AppText>

          <FormField
            label="Query (optional)"
            placeholder="dentists in Leeds with no website"
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            maxLength={200}
            hint="Leave empty to use your configured industries and areas."
          />

          <NeonButton
            label="Queue one search run"
            icon="search-outline"
            onPress={() => void cloud.runDiscovery(query)}
            loading={cloud.busy === 'discovery'}
            disabled={!discoveryEnabled}
          />
          <NeonButton
            label="Run worker now"
            icon="flash-outline"
            variant="ghost"
            onPress={() => void cloud.runWorker()}
            loading={cloud.busy === 'worker'}
          />

          {lastRun ? (
            <View
              style={{
                marginTop: spacing.sm,
                paddingTop: spacing.md,
                borderTopWidth: 1,
                borderTopColor: colors.hairline,
                gap: 3,
              }}
            >
              <AppText variant="micro" style={{ letterSpacing: 1, color: colors.textMuted }}>
                {`LAST RUN · ${lastRun.status.toUpperCase()} · ${relativeFromIso(lastRun.started_at)}`}
              </AppText>
              <AppText variant="caption" numberOfLines={2}>
                {lastRun.query || 'no query'}
              </AppText>
              <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
                {`FOUND ${lastRun.found} · KEPT ${lastRun.inserted} · SKIPPED ${lastRun.skipped}`}
              </AppText>
              {lastRun.error ? (
                <AppText variant="micro" style={{ color: colors.danger, letterSpacing: 0 }}>
                  {lastRun.error}
                </AppText>
              ) : null}
            </View>
          ) : null}
        </Panel>
      </FadeInView>

      <FadeInView delay={80} style={{ marginTop: spacing.xxl }}>
        <SectionHeader label="Service catalog" />
        <Panel padded={false}>
          <View style={{ padding: spacing.lg, paddingBottom: spacing.sm }}>
            <AppText variant="caption">
              A service cannot be enabled without a price, and NOVA never invents one. Set your price
              here and the service becomes recommendable.
            </AppText>
          </View>
          {cloud.catalog.length === 0 ? (
            <View style={{ padding: spacing.lg }}>
              <EmptyState
                compact
                icon="pricetags-outline"
                title="No services yet"
                body="The catalog is seeded when your owner account is created. Refresh if this stays empty."
              />
            </View>
          ) : (
            cloud.catalog.map((service) => (
              <CatalogRow
                key={service.id}
                service={service}
                draft={
                  prices[service.id] ??
                  (service.price_cents !== null ? (service.price_cents / 100).toFixed(2) : '')
                }
                onChange={(value) =>
                  setPrices((previous) => ({ ...previous, [service.id]: value }))
                }
                onSave={() => void savePrice(service)}
                saving={savingId === service.id}
              />
            ))
          )}
        </Panel>
      </FadeInView>

      <FadeInView delay={120} style={{ marginTop: spacing.xxl }}>
        <SectionHeader
          label={`Leads · ${cloud.leads.length}`}
          actionLabel={cloud.busy === 'refresh' ? 'Refreshing' : 'Refresh'}
          onAction={() => void cloud.refresh()}
        />
        <Panel padded={false}>
          {cloud.leads.length === 0 ? (
            <View style={{ padding: spacing.lg }}>
              <EmptyState
                compact
                icon="business-outline"
                title="No leads yet"
                body="Arm discovery, queue a run and let the worker execute it. Only real businesses it found will appear here."
              />
            </View>
          ) : (
            cloud.leads.map((lead) => (
              <View
                key={lead.id}
                style={{
                  paddingHorizontal: spacing.lg,
                  paddingVertical: spacing.md,
                  borderTopWidth: 1,
                  borderTopColor: colors.hairline,
                  gap: 3,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                  <AppText variant="bodyStrong" style={{ flex: 1, fontSize: 13.5 }} numberOfLines={1}>
                    {lead.business_name}
                  </AppText>
                  <AppText variant="title" style={{ fontSize: 16, color: scoreTone(lead.score) }}>
                    {lead.score === null ? '—' : String(lead.score)}
                  </AppText>
                </View>
                <AppText variant="micro" numberOfLines={1} style={{ letterSpacing: 0.4 }}>
                  {lead.domain ?? lead.website ?? 'no website'} · {lead.status.toUpperCase()}
                </AppText>
                {lead.recommended_service ? (
                  <AppText variant="micro" style={{ color: colors.violetBright, letterSpacing: 0.3 }}>
                    {`RECOMMENDED · ${lead.recommended_service.toUpperCase()}`}
                  </AppText>
                ) : (
                  <AppText variant="micro" style={{ color: colors.amber, letterSpacing: 0.3 }}>
                    NO PRICED SERVICE ENABLED
                  </AppText>
                )}
                {lead.verified === false ? (
                  <AppText
                    variant="micro"
                    style={{ color: colors.danger, letterSpacing: 0, lineHeight: 15 }}
                  >
                    {`NOT A BUSINESS PAGE · ${lead.verification_reason ?? 'SENTINEL rejected it'}`}
                  </AppText>
                ) : null}
                {lead.verified === true ? (
                  <AppText variant="micro" style={{ color: colors.success, letterSpacing: 0.3 }}>
                    {`VERIFIED · ${lead.verification_reason ?? 'business page confirmed'}`}
                  </AppText>
                ) : null}
                {lead.signals ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
                    {lead.signals.outdated_site === true ? (
                      <Chip label="OUTDATED SITE" color={colors.amber} />
                    ) : null}
                    {lead.signals.no_ai_offer === true ? (
                      <Chip label="NO BOOKING" color={colors.violet} />
                    ) : null}
                    {lead.signals.unanswered_reviews === null ? (
                      <Chip label="REVIEWS UNKNOWN" color={colors.textDim} />
                    ) : null}
                  </View>
                ) : null}
                <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center' }}>
                  <StatusDot color={leadTone(lead.status)} size={4} />
                  <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
                    {`FOUND ${relativeFromIso(lead.discovered_at)} · ${
                      lead.research_confidence === null
                        ? lead.score === null
                          ? 'NOT SCORED YET'
                          : 'NO CONFIDENCE STORED'
                        : `CONFIDENCE ${confidenceLabel(lead.research_confidence)}`
                    }`}
                  </AppText>
                </View>
              </View>
            ))
          )}
        </Panel>
      </FadeInView>

      <FadeInView delay={160} style={{ marginTop: spacing.xxl }}>
        <Panel>
          <AppText variant="caption">
            Scores are deterministic: industry match, area match, website presence and reachability,
            HTTPS, content depth, a public contact address and captured evidence. Every reason is stored
            with the lead, so a score can always be explained.
          </AppText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md }}>
            <Chip label={`Cap ${cap}/day`} color={colors.cyan} />
            <Chip label={`Threshold ${threshold}`} color={colors.violet} />
            <Chip label={`${cloud.catalog.filter((s) => s.enabled).length} priced services`} color={colors.emerald} />
          </View>
        </Panel>
      </FadeInView>
    </Screen>
  );
}
