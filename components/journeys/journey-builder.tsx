"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  Edit3,
  FastForward,
  GitBranch,
  LogOut,
  Mail,
  MessageSquare,
  Pause,
  Play,
  Plus,
  Rocket,
  Save,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  StopCircle,
  Trash2,
  Users,
  Zap,
} from "lucide-react";
import { api, Button, Loading, Notice } from "../common";
import { ContactQueryBuilder } from "../query-builder";
import { useDate } from "../time-zone";
import type { QueryGroup } from "@/lib/query-builder";
import { defaultTimeZone, timeZones } from "@/lib/time-zone";
import type {
  JourneyCondition,
  JourneyExitRules,
  JourneyGoal,
  JourneySendWindow,
  JourneyStep,
  JourneyTrigger,
  JourneyValidationIssue,
  ReentryPolicy,
} from "@/lib/journeys/schema";

type JourneyEmailMeta = {
  id: string;
  stepId: string;
  name: string;
  subject: string;
  preheader: string;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
  serviceNotice: boolean;
  preferenceCategoryId: string | null;
  preferenceExclusionIds: string[];
  footerId: string | null;
};

type JourneyVersionData = {
  id: string;
  versionNumber: number;
  status: string;
  trigger: JourneyTrigger;
  entryStepId: string | null;
  steps: JourneyStep[];
  exitRules: JourneyExitRules;
  goal: JourneyGoal;
  sendWindow: JourneySendWindow;
  publishedAt: string | null;
  emails: JourneyEmailMeta[];
};

type StepMetric = {
  waiting: number;
  sent: number;
  delivered: number;
  bounced: number;
  unsubscribed: number;
  opened: number;
  proxyOpened: number;
  clicked: number;
  skipped: number;
  exited: number;
  failed: number;
  branchedYes: number;
  branchedNo: number;
  waited: number;
};

type JourneyDetail = {
  id: string;
  name: string;
  description: string;
  status: string;
  reentryPolicy: ReentryPolicy;
  reentryCooldownDays: number | null;
  activeVersionId: string | null;
  draftVersionId: string | null;
  lastEvaluatedAt: string | null;
  lastError: string | null;
  versions: {
    id: string;
    versionNumber: number;
    status: string;
    publishedAt: string | null;
  }[];
  selectedVersion: JourneyVersionData | null;
  stepMetrics: Record<string, StepMetric>;
  validation: JourneyValidationIssue[];
};

type BuilderOptions = {
  audiences: { id: string; name: string; sourceType: string }[];
  funraisinEvents: { id: string; name: string; eventDate: string | null }[];
  sentCampaigns: { id: string; name: string; subject: string }[];
  preferenceCategories: { id: string; title: string }[];
  footers: { id: string; name: string; isDefault: boolean }[];
  templates: { id: string; name: string }[];
  mirrorFields: string[];
  mirrorReady: boolean;
  timeZone: string;
  mailgunDomains: { name: string; status: string; sending: boolean }[];
};

type EnrollmentRow = {
  id: string;
  email: string;
  status: string;
  currentStepId: string | null;
  nextRunAt: string;
  enteredAt: string;
  completedAt: string | null;
  exitReason: string | null;
  goalAchievedAt: string | null;
  lastError: string | null;
  isTest: boolean;
  person: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    salesforceId: string | null;
  };
  version: { versionNumber: number };
  _count: { deliveries: number; stepLogs: number };
};

type EnrollmentDetail = EnrollmentRow & {
  stepLogs: {
    id: string;
    stepId: string;
    stepType: string;
    outcome: string;
    detail: string | null;
    createdAt: string;
  }[];
  deliveries: {
    id: string;
    stepId: string;
    subject: string;
    status: string;
    sentAt: string | null;
    deliveredAt: string | null;
    openedAt: string | null;
    proxyOpenedAt: string | null;
    clickedAt: string | null;
    bouncedAt: string | null;
    unsubscribedAt: string | null;
    error: string | null;
  }[];
};

type ResultsPayload = {
  versionId?: string;
  versionNumber?: number;
  summary: {
    totalEntered: number;
    active: number;
    completed: number;
    exited: number;
    failed: number;
    goals: number;
  } | null;
  steps: {
    stepId: string;
    label: string;
    subject: string;
    waiting: number;
    sent: number;
    delivered: number;
    bounced: number;
    unsubscribed: number;
    opened: number;
    proxyOpened: number;
    clicked: number;
    skipped: number;
    failed: number;
    openRate: number;
    clickRate: number;
  }[];
};

const EMPTY_RULES: QueryGroup = { conjunction: "AND", items: [] };
const WEEKDAYS = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [0, "Sun"],
] as const;

const SENDER_PRESETS = [
  {
    id: "mito-foundation",
    label: "Mito Foundation",
    fromName: "Mito Foundation",
    fromEmail: "communications@mito.org.au",
    replyToEmail: "communications@mito.org.au",
  },
  {
    id: "bloody-long-walk",
    label: "The Bloody Long Walk",
    fromName: "The Bloody Long Walk",
    fromEmail: "bloodylongwalk@mito.org.au",
    replyToEmail: "bloodylongwalk@mito.org.au",
  },
] as const;

type InsertionAnchor =
  | { kind: "entry" }
  | { kind: "next"; parentId: string }
  | { kind: "yes"; parentId: string }
  | { kind: "no"; parentId: string };

function newStepId(prefix: string) {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

function createStepTemplate(
  type: JourneyStep["type"],
  steps: JourneyStep[],
): JourneyStep {
  if (type === "send_email") {
    const count = steps.filter((s) => s.type === "send_email").length + 1;
    return {
      id: newStepId("email"),
      type: "send_email",
      label: `Email ${count}`,
      nextStepId: null,
    };
  }
  if (type === "wait_duration") {
    return {
      id: newStepId("wait"),
      type: "wait_duration",
      label: "Wait 3 days",
      amount: 3,
      unit: "days",
      respectSendWindow: true,
      nextStepId: null,
    };
  }
  if (type === "wait_until_date") {
    return {
      id: newStepId("date"),
      type: "wait_until_date",
      label: "Wait until date",
      mode: "fixed",
      fixedDate: "",
      relativeDays: -7,
      localTime: "09:00",
      nextStepId: null,
    };
  }
  if (type === "condition_split") {
    const firstEmail = steps.find((s) => s.type === "send_email");
    return {
      id: newStepId("split"),
      type: "condition_split",
      label: firstEmail ? `Opened ${firstEmail.label}?` : "Check condition",
      condition: firstEmail
        ? {
            kind: "prior_email_engagement",
            stepId: firstEmail.id,
            event: "opened",
            includeAppleMpp: false,
          }
        : {
            kind: "contact_mirror_rule",
            rules: EMPTY_RULES,
          },
      yesStepId: null,
      noStepId: null,
    };
  }
  return {
    id: newStepId("exit"),
    type: "exit",
    label: "Exit journey",
    reason: "Reached exit step",
  };
}

function summarizeTrigger(
  trigger: JourneyTrigger,
  options: BuilderOptions | null,
): string {
  if (trigger.type === "audience") {
    const aud = options?.audiences.find((a) => a.id === trigger.audienceId);
    return aud
      ? `${aud.name} (${trigger.mode === "ongoing" ? "ongoing" : "one-time"})`
      : "Choose an Audience";
  }
  if (trigger.type === "contact_mirror_rule") {
    const count = trigger.rules?.items?.length ?? 0;
    return count
      ? `${count} Salesforce Contact ${count === 1 ? "rule" : "rules"}`
      : "Configure Salesforce Contact field rules";
  }
  if (trigger.type === "funraisin_registration") {
    if (!trigger.eventIds.length)
      return `Any Funraisin event${trigger.paidOnly ? " (paid)" : ""}`;
    return `${trigger.eventIds.length} selected Funraisin ${trigger.eventIds.length === 1 ? "event" : "events"}`;
  }
  if (trigger.type === "funraisin_donation") {
    const min = trigger.minAmount != null ? ` · min $${trigger.minAmount}` : "";
    return trigger.eventIds.length
      ? `${trigger.eventIds.length} event(s)${min}`
      : `Any Funraisin donation${min}`;
  }
  if (trigger.type === "campaign_engagement") {
    const camp = options?.sentCampaigns.find(
      (c) => c.id === trigger.campaignId,
    );
    return camp
      ? `${trigger.event === "clicked" ? "Clicked" : "Opened"} "${camp.name}"`
      : "Choose a sent Campaign";
  }
  return "Manual or test enrollment only";
}

function summarizeStep(
  step: JourneyStep,
  email: JourneyEmailMeta | undefined,
  steps: JourneyStep[],
  options: BuilderOptions | null,
): string {
  if (step.type === "send_email") {
    return email?.subject?.trim() || "No subject yet — click to design email";
  }
  if (step.type === "wait_duration") {
    return `Wait ${step.amount} ${step.unit}${step.respectSendWindow ? " · send window" : ""}`;
  }
  if (step.type === "wait_until_date") {
    if (step.mode === "event_relative") {
      const d = step.relativeDays ?? 0;
      const rel =
        d === 0
          ? "Day of event"
          : d < 0
            ? `${Math.abs(d)} day(s) before event`
            : `${d} day(s) after event`;
      return `${rel} at ${step.localTime}`;
    }
    return step.fixedDate
      ? `Until ${step.fixedDate} at ${step.localTime}`
      : "Set target date";
  }
  if (step.type === "condition_split") {
    const c = step.condition;
    if (c.kind === "prior_email_engagement") {
      const ref = steps.find((s) => s.id === c.stepId);
      return `${c.event === "clicked" ? "Clicked" : "Opened"} ${ref?.label || "earlier email"}`;
    }
    if (c.kind === "contact_mirror_rule") {
      const n = c.rules?.items?.length ?? 0;
      return n
        ? `Matches ${n} Contact field rule(s)`
        : "Set Contact field rules";
    }
    if (c.kind === "audience_member") {
      const aud = options?.audiences.find((a) => a.id === c.audienceId);
      return `${c.inAudience ? "In" : "Not in"} ${aud?.name || "audience"}`;
    }
    const cat = options?.preferenceCategories.find(
      (p) => p.id === c.categoryId,
    );
    return `${c.optedIn ? "Opted in" : "Opted out"} · ${cat?.title || "category"}`;
  }
  return step.reason || "End enrollment";
}

export function JourneyBuilder({
  id,
  userEmail,
}: {
  id: string;
  userEmail: string;
}) {
  const router = useRouter();
  const formatDate = useDate();

  const [journey, setJourney] = useState<JourneyDetail | null>(null);
  const [options, setOptions] = useState<BuilderOptions | null>(null);
  const [tab, setTab] = useState<
    "flow" | "settings" | "enrollments" | "results"
  >("flow");
  const [selectedId, setSelectedId] = useState<string>("__trigger__");
  const [addMenuKey, setAddMenuKey] = useState<string | null>(null);

  // Editable draft state mirrored from selectedVersion
  const [trigger, setTrigger] = useState<JourneyTrigger>({
    type: "audience",
    audienceId: "",
    mode: "ongoing",
  });
  const [entryStepId, setEntryStepId] = useState<string | null>(null);
  const [steps, setSteps] = useState<JourneyStep[]>([]);
  const [exitRules, setExitRules] = useState<JourneyExitRules>({
    exitOnUnsubscribe: true,
    exitAudienceIds: [],
    exitOnFunraisinDonation: { enabled: false, eventIds: [] },
    contactRules: EMPTY_RULES,
  });
  const [goal, setGoal] = useState<JourneyGoal>(null);
  const [sendWindow, setSendWindow] = useState<JourneySendWindow>({
    enabled: false,
    timeZone: defaultTimeZone,
    daysOfWeek: [1, 2, 3, 4, 5],
    startHour: 8,
    endHour: 19,
  });

  // Journey-level settings state
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [reentryPolicy, setReentryPolicy] =
    useState<ReentryPolicy>("once_ever");
  const [reentryCooldownDays, setReentryCooldownDays] = useState<number>(30);

  // Quick email metadata editor for selected send_email step
  const [emailMeta, setEmailMeta] = useState<JourneyEmailMeta | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [testRecipient, setTestRecipient] = useState(userEmail);

  // Enrollments & Results state
  const [enrollments, setEnrollments] = useState<{
    total: number;
    rows: EnrollmentRow[];
  } | null>(null);
  const [enrollmentFilter, setEnrollmentFilter] = useState("all");
  const [includeTest, setIncludeTest] = useState(true);
  const [enrollmentSearch, setEnrollmentSearch] = useState("");
  const [inspectedEnrollment, setInspectedEnrollment] =
    useState<EnrollmentDetail | null>(null);
  const [enrollEmailInput, setEnrollEmailInput] = useState(userEmail);
  const [results, setResults] = useState<ResultsPayload | null>(null);

  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [validationIssues, setValidationIssues] = useState<
    JourneyValidationIssue[]
  >([]);

  const hydrateFromDetail = useCallback((data: JourneyDetail) => {
    setJourney(data);
    setName(data.name);
    setDescription(data.description);
    setReentryPolicy(data.reentryPolicy);
    setReentryCooldownDays(data.reentryCooldownDays ?? 30);
    setValidationIssues(data.validation || []);
    const v = data.selectedVersion;
    if (v) {
      setTrigger(v.trigger);
      setEntryStepId(v.entryStepId);
      setSteps(v.steps || []);
      setExitRules(
        v.exitRules || {
          exitOnUnsubscribe: true,
          exitAudienceIds: [],
          exitOnFunraisinDonation: { enabled: false, eventIds: [] },
          contactRules: EMPTY_RULES,
        },
      );
      setGoal(v.goal ?? null);
      setSendWindow(
        v.sendWindow ?? {
          enabled: false,
          timeZone: defaultTimeZone,
          daysOfWeek: [1, 2, 3, 4, 5],
          startHour: 8,
          endHour: 19,
        },
      );
    }
    setDirty(false);
  }, []);

  const loadJourney = useCallback(
    async (versionId?: string) => {
      const url = versionId
        ? `journeys/${id}?versionId=${encodeURIComponent(versionId)}`
        : `journeys/${id}`;
      const data: JourneyDetail = await api(url);
      hydrateFromDetail(data);
    },
    [id, hydrateFromDetail],
  );

  useEffect(() => {
    Promise.all([loadJourney(), api("journeys/options")])
      .then(([, opts]) => setOptions(opts))
      .catch((e) => setNotice({ kind: "error", text: (e as Error).message }));
  }, [loadJourney]);

  const isDraft = journey?.selectedVersion?.status === "draft";
  const stepMap = useMemo(() => new Map(steps.map((s) => [s.id, s])), [steps]);
  const emailsByStep = useMemo(
    () =>
      new Map(
        (journey?.selectedVersion?.emails ?? []).map((e) => [e.stepId, e]),
      ),
    [journey],
  );

  const selectedStep =
    selectedId !== "__trigger__" ? (stepMap.get(selectedId) ?? null) : null;

  useEffect(() => {
    setSelectedTemplateId("");
    if (selectedStep?.type === "send_email") {
      setEmailMeta(emailsByStep.get(selectedStep.id) ?? null);
    } else {
      setEmailMeta(null);
    }
  }, [selectedStep, emailsByStep]);

  const loadEnrollments = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (enrollmentFilter !== "all") params.set("status", enrollmentFilter);
      if (includeTest) params.set("includeTest", "1");
      if (enrollmentSearch.trim()) params.set("q", enrollmentSearch.trim());
      const data = await api(`journeys/${id}/enrollments?${params.toString()}`);
      setEnrollments(data);
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    }
  }, [id, enrollmentFilter, includeTest, enrollmentSearch]);

  const loadResults = useCallback(async () => {
    try {
      const vId = journey?.selectedVersion?.id;
      const url = vId
        ? `journeys/${id}/results?versionId=${encodeURIComponent(vId)}`
        : `journeys/${id}/results`;
      const data = await api(url);
      setResults(data);
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    }
  }, [id, journey?.selectedVersion?.id]);

  useEffect(() => {
    if (tab === "enrollments") void loadEnrollments();
    if (tab === "results") void loadResults();
  }, [tab, loadEnrollments, loadResults]);

  async function saveDraft(silent = false): Promise<JourneyDetail | null> {
    setBusy("save");
    if (!silent) setNotice(null);
    try {
      const updated: JourneyDetail = await api(`journeys/${id}/draft`, "PUT", {
        trigger,
        entryStepId,
        steps,
        exitRules,
        goal,
        sendWindow,
      });
      hydrateFromDetail(updated);
      if (!silent) setNotice({ kind: "ok", text: "Draft saved." });
      return updated;
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
      return null;
    } finally {
      setBusy("");
    }
  }

  async function saveJourneyMeta() {
    setBusy("settings");
    setNotice(null);
    try {
      await api(`journeys/${id}`, "PATCH", {
        name: name.trim(),
        description: description.trim(),
        reentryPolicy,
        reentryCooldownDays:
          reentryPolicy === "cooldown_days" ? reentryCooldownDays : null,
      });
      if (isDraft) {
        await api(`journeys/${id}/draft`, "PUT", {
          trigger,
          entryStepId,
          steps,
          exitRules,
          goal,
          sendWindow,
        });
      }
      await loadJourney(journey?.selectedVersion?.id);
      setNotice({ kind: "ok", text: "Journey settings saved." });
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function saveEmailQuickMeta(patch: Partial<JourneyEmailMeta>) {
    if (!emailMeta || !isDraft) return;
    const merged = { ...emailMeta, ...patch };
    setEmailMeta(merged);
    try {
      await api(`journeys/${id}/emails/${emailMeta.id}`, "PATCH", patch);
      setJourney((prev) =>
        prev && prev.selectedVersion
          ? {
              ...prev,
              selectedVersion: {
                ...prev.selectedVersion,
                emails: prev.selectedVersion.emails.map((e) =>
                  e.id === emailMeta.id ? merged : e,
                ),
              },
            }
          : prev,
      );
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    }
  }

  async function openEmailEditor(stepId: string, openAi = false) {
    let targetEmailId = emailsByStep.get(stepId)?.id;
    if (dirty || !targetEmailId) {
      const saved = await saveDraft(true);
      targetEmailId = saved?.selectedVersion?.emails.find(
        (e) => e.stepId === stepId,
      )?.id;
    }
    if (targetEmailId) {
      router.push(
        `/journeys/${id}/emails/${targetEmailId}${openAi ? "?ai=1" : ""}`,
      );
    }
  }

  async function applyTemplateToStep(
    stepId: string,
    templateId: string,
    andOpen = false,
  ) {
    if (!templateId || !isDraft) return;
    setBusy("apply_template");
    setNotice(null);
    try {
      let targetEmailId = emailsByStep.get(stepId)?.id;
      if (dirty || !targetEmailId) {
        const saved = await saveDraft(true);
        targetEmailId = saved?.selectedVersion?.emails.find(
          (e) => e.stepId === stepId,
        )?.id;
      }
      if (!targetEmailId) return;
      await api(
        `journeys/${id}/emails/${targetEmailId}/apply-template`,
        "POST",
        { templateId },
      );
      const templateName =
        options?.templates.find((t) => t.id === templateId)?.name || "Template";
      setSelectedTemplateId("");
      if (andOpen) {
        router.push(`/journeys/${id}/emails/${targetEmailId}`);
      } else {
        setNotice({
          kind: "ok",
          text: `Loaded "${templateName}" into this email step.`,
        });
      }
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function startNewDraft() {
    setBusy("draft");
    setNotice(null);
    try {
      const updated: JourneyDetail = await api(`journeys/${id}/draft`, "POST");
      hydrateFromDetail(updated);
      setNotice({
        kind: "ok",
        text: `Created Draft v${updated.selectedVersion?.versionNumber}. Live enrollments continue uninterrupted on the published version.`,
      });
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function handleValidate() {
    setBusy("validate");
    setNotice(null);
    try {
      if (isDraft && dirty) {
        const saved = await saveDraft(true);
        if (!saved) return;
      }
      const res = await api(`journeys/${id}/validate`, "POST");
      setValidationIssues(res.issues || []);
      const errors = (res.issues || []).filter(
        (i: JourneyValidationIssue) => i.level === "error",
      );
      setNotice(
        errors.length
          ? {
              kind: "error",
              text: `${errors.length} issue(s) need attention before publishing.`,
            }
          : { kind: "ok", text: "Validation passed — ready to publish." },
      );
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function handlePublish() {
    setBusy("publish");
    setNotice(null);
    try {
      if (isDraft && dirty) {
        const saved = await saveDraft(true);
        if (!saved) return;
      }
      const updated: JourneyDetail = await api(
        `journeys/${id}/publish`,
        "POST",
      );
      hydrateFromDetail(updated);
      setNotice({
        kind: "ok",
        text: `Published v${updated.selectedVersion?.versionNumber} — journey is now active.`,
      });
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function handleStatusAction(
    action: "pause" | "resume" | "drain" | "stop" | "archive",
  ) {
    if (
      (action === "stop" || action === "archive") &&
      !window.confirm(
        action === "stop"
          ? "Cancel all active enrollments and pause this journey?"
          : "Archive this journey and cancel all active enrollments?",
      )
    ) {
      return;
    }
    setBusy(action);
    setNotice(null);
    try {
      const updated: JourneyDetail = await api(
        `journeys/${id}/status`,
        "POST",
        {
          action,
        },
      );
      hydrateFromDetail(updated);
      setNotice({
        kind: "ok",
        text: `Journey status updated (${updated.status}).`,
      });
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function handleTestOrManualEnroll(isTest: boolean) {
    const address = enrollEmailInput.trim();
    if (!address) return;
    setBusy(isTest ? "test_enroll" : "manual_enroll");
    setNotice(null);
    try {
      if (isTest && isDraft && dirty) {
        const saved = await saveDraft(true);
        if (!saved) return;
      }
      const enrolled: EnrollmentDetail = await api(
        `journeys/${id}/enroll`,
        "POST",
        {
          email: address,
          isTest,
          versionId: journey?.selectedVersion?.id,
        },
      );
      setInspectedEnrollment(enrolled);
      setTab("enrollments");
      await loadEnrollments();
      setNotice({
        kind: "ok",
        text: isTest
          ? `Test enrolled ${address}. Use "Advance now" to step past any wait delays.`
          : `Enrolled ${address} into this journey.`,
      });
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function handleAdvanceTest(enrollmentId: string) {
    setBusy(`adv_${enrollmentId}`);
    setNotice(null);
    try {
      const updated: EnrollmentDetail = await api(
        `journeys/${id}/enrollments/${enrollmentId}/advance`,
        "POST",
      );
      setInspectedEnrollment(updated);
      await loadEnrollments();
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function handleExitEnrollment(enrollmentId: string) {
    setBusy(`exit_${enrollmentId}`);
    try {
      await api(`journeys/${id}/enrollments/${enrollmentId}/exit`, "POST");
      await loadEnrollments();
      if (inspectedEnrollment?.id === enrollmentId) {
        const detail = await api(`journeys/${id}/enrollments/${enrollmentId}`);
        setInspectedEnrollment(detail);
      }
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  function insertStep(anchor: InsertionAnchor, type: JourneyStep["type"]) {
    if (!isDraft) return;
    const created = createStepTemplate(type, steps);

    // Find current downstream child at this anchor so we splice cleanly.
    let downstream: string | null = null;
    if (anchor.kind === "entry") {
      downstream = entryStepId;
    } else {
      const parent = stepMap.get(anchor.parentId);
      if (!parent) return;
      if (anchor.kind === "next" && "nextStepId" in parent)
        downstream = parent.nextStepId;
      if (anchor.kind === "yes" && parent.type === "condition_split")
        downstream = parent.yesStepId;
      if (anchor.kind === "no" && parent.type === "condition_split")
        downstream = parent.noStepId;
    }

    const wiredStep: JourneyStep =
      created.type === "condition_split"
        ? { ...created, yesStepId: downstream }
        : created.type === "exit"
          ? created
          : { ...created, nextStepId: downstream };

    const nextSteps = steps.map((step) => {
      if (anchor.kind === "entry" || step.id !== anchor.parentId) return step;
      if (anchor.kind === "next" && "nextStepId" in step)
        return { ...step, nextStepId: wiredStep.id };
      if (anchor.kind === "yes" && step.type === "condition_split")
        return { ...step, yesStepId: wiredStep.id };
      if (anchor.kind === "no" && step.type === "condition_split")
        return { ...step, noStepId: wiredStep.id };
      return step;
    });
    nextSteps.push(wiredStep);

    if (anchor.kind === "entry") {
      setEntryStepId(wiredStep.id);
    }
    setSteps(nextSteps);
    setSelectedId(wiredStep.id);
    setAddMenuKey(null);
    setDirty(true);
  }

  function updateStep(
    stepId: string,
    updater: (step: JourneyStep) => JourneyStep,
  ) {
    if (!isDraft) return;
    setSteps((prev) => prev.map((s) => (s.id === stepId ? updater(s) : s)));
    setDirty(true);
  }

  function deleteStep(stepId: string) {
    if (!isDraft) return;
    const target = stepMap.get(stepId);
    if (!target) return;
    const replacement =
      target.type === "condition_split"
        ? target.yesStepId
        : target.type === "exit"
          ? null
          : target.nextStepId;

    const nextEntry = entryStepId === stepId ? replacement : entryStepId;
    const nextSteps = steps
      .filter((s) => s.id !== stepId)
      .map((s) => {
        if (s.type === "condition_split") {
          return {
            ...s,
            yesStepId: s.yesStepId === stepId ? replacement : s.yesStepId,
            noStepId: s.noStepId === stepId ? replacement : s.noStepId,
          };
        }
        if (s.type === "exit") return s;
        return {
          ...s,
          nextStepId: s.nextStepId === stepId ? replacement : s.nextStepId,
        };
      });

    // Drop unreachable orphans left behind when deleting a branch.
    const reachable = new Set<string>();
    const mapAfter = new Map(nextSteps.map((s) => [s.id, s]));
    const walk = (cursor: string | null) => {
      if (!cursor || reachable.has(cursor)) return;
      const node = mapAfter.get(cursor);
      if (!node) return;
      reachable.add(cursor);
      if (node.type === "condition_split") {
        walk(node.yesStepId);
        walk(node.noStepId);
      } else if (node.type !== "exit") {
        walk(node.nextStepId);
      }
    };
    walk(nextEntry);

    setEntryStepId(nextEntry);
    setSteps(nextSteps.filter((s) => reachable.has(s.id)));
    setSelectedId("__trigger__");
    setDirty(true);
  }

  function renderAddSlot(anchor: InsertionAnchor, key: string) {
    if (!isDraft) return <div className="journey-connector-line" />;
    const open = addMenuKey === key;
    return (
      <div className="journey-add-slot">
        <div className="journey-connector-line" />
        <button
          type="button"
          className={`journey-add-btn${open ? " active" : ""}`}
          title="Add step"
          onClick={() => setAddMenuKey(open ? null : key)}
        >
          <Plus size={14} />
        </button>
        {open && (
          <div className="journey-add-popover">
            <button
              type="button"
              onClick={() => insertStep(anchor, "send_email")}
            >
              <Mail size={15} />
              <span>
                <strong>Send email</strong>
                <small>Design and send via Mailgun</small>
              </span>
            </button>
            <button
              type="button"
              onClick={() => insertStep(anchor, "wait_duration")}
            >
              <Clock size={15} />
              <span>
                <strong>Time delay</strong>
                <small>Wait minutes, hours, days, or weeks</small>
              </span>
            </button>
            <button
              type="button"
              onClick={() => insertStep(anchor, "wait_until_date")}
            >
              <CalendarClock size={15} />
              <span>
                <strong>Wait until date</strong>
                <small>Fixed date or relative to event date</small>
              </span>
            </button>
            <button
              type="button"
              onClick={() => insertStep(anchor, "condition_split")}
            >
              <GitBranch size={15} />
              <span>
                <strong>Conditional split</strong>
                <small>Branch on opens, clicks, fields, or audience</small>
              </span>
            </button>
            <button type="button" onClick={() => insertStep(anchor, "exit")}>
              <LogOut size={15} />
              <span>
                <strong>Exit journey</strong>
                <small>End enrollment on this branch</small>
              </span>
            </button>
            <div className="journey-add-coming-soon">
              <MessageSquare size={15} />
              <span>
                <strong>Send SMS (Twilio)</strong>
                <small>Planned channel — coming next</small>
              </span>
            </div>
          </div>
        )}
        <div className="journey-connector-line" />
      </div>
    );
  }

  function renderChain(
    startId: string | null,
    seen = new Set<string>(),
  ): React.ReactNode {
    if (!startId || seen.has(startId)) return null;
    const step = stepMap.get(startId);
    if (!step) return null;
    const nextSeen = new Set(seen);
    nextSeen.add(startId);

    const metric = journey?.stepMetrics[step.id];
    const email =
      step.type === "send_email" ? emailsByStep.get(step.id) : undefined;
    const stepErrors = validationIssues.filter(
      (i) => i.stepId === step.id && i.level === "error",
    );
    const active = selectedId === step.id;

    const icon =
      step.type === "send_email" ? (
        <Mail size={16} />
      ) : step.type === "wait_duration" ? (
        <Clock size={16} />
      ) : step.type === "wait_until_date" ? (
        <CalendarClock size={16} />
      ) : step.type === "condition_split" ? (
        <GitBranch size={16} />
      ) : (
        <LogOut size={16} />
      );

    const typeLabel =
      step.type === "send_email"
        ? "Send email"
        : step.type === "wait_duration"
          ? "Delay"
          : step.type === "wait_until_date"
            ? "Wait until date"
            : step.type === "condition_split"
              ? "Conditional split"
              : "Exit";

    return (
      <div key={step.id} className="journey-branch-column">
        <div
          role="button"
          tabIndex={0}
          className={`journey-node journey-node-${step.type}${active ? " selected" : ""}${stepErrors.length ? " has-error" : ""}`}
          onClick={() => {
            setSelectedId(step.id);
            setAddMenuKey(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") setSelectedId(step.id);
          }}
        >
          <div className="journey-node-head">
            <span className="journey-node-icon">{icon}</span>
            <div className="journey-node-titles">
              <span className="journey-node-kind">{typeLabel}</span>
              <strong>{step.label}</strong>
            </div>
            {stepErrors.length > 0 && (
              <span
                className="journey-node-warn"
                title={stepErrors.map((e) => e.message).join(" ")}
              >
                <AlertTriangle size={14} />
              </span>
            )}
          </div>
          <div className="journey-node-summary">
            {summarizeStep(step, email, steps, options)}
          </div>
          {metric && (
            <div className="journey-node-metrics">
              {metric.waiting > 0 && <span>{metric.waiting} waiting</span>}
              {step.type === "send_email" && (
                <>
                  <span>{metric.sent} sent</span>
                  <span>{metric.opened} opened</span>
                  <span>{metric.clicked} clicked</span>
                </>
              )}
              {step.type === "condition_split" && (
                <>
                  <span>Yes: {metric.branchedYes}</span>
                  <span>No: {metric.branchedNo}</span>
                </>
              )}
            </div>
          )}
        </div>

        {step.type === "condition_split" ? (
          <div className="journey-split-branches">
            <div className="journey-split-arm">
              <div className="journey-split-pill yes">Yes</div>
              {renderAddSlot(
                { kind: "yes", parentId: step.id },
                `yes:${step.id}`,
              )}
              {step.yesStepId ? (
                renderChain(step.yesStepId, nextSeen)
              ) : (
                <div className="journey-end-pill">End</div>
              )}
            </div>
            <div className="journey-split-arm">
              <div className="journey-split-pill no">No</div>
              {renderAddSlot(
                { kind: "no", parentId: step.id },
                `no:${step.id}`,
              )}
              {step.noStepId ? (
                renderChain(step.noStepId, nextSeen)
              ) : (
                <div className="journey-end-pill">End</div>
              )}
            </div>
          </div>
        ) : step.type === "exit" ? null : (
          <>
            {renderAddSlot(
              { kind: "next", parentId: step.id },
              `next:${step.id}`,
            )}
            {step.nextStepId ? (
              renderChain(step.nextStepId, nextSeen)
            ) : (
              <div className="journey-end-pill">End</div>
            )}
          </>
        )}
      </div>
    );
  }

  if (!journey) return <Loading />;

  const emailSteps = steps.filter((s) => s.type === "send_email");
  const errorIssues = validationIssues.filter((i) => i.level === "error");

  return (
    <div className="journey-workspace">
      <div className="journey-topbar">
        <div className="journey-topbar-left">
          <Link href="/journeys" className="journey-back-link">
            <ArrowLeft size={15} /> Journeys
          </Link>
          <div className="journey-title-block">
            <h1>{journey.name}</h1>
            <div className="journey-title-badges">
              <span
                className={`badge${
                  journey.status === "active"
                    ? " green"
                    : journey.status === "paused" ||
                        journey.status === "draining"
                      ? " amber"
                      : ""
                }`}
              >
                {journey.status === "draining"
                  ? "Stopping entries"
                  : journey.status[0]!.toUpperCase() + journey.status.slice(1)}
              </span>
              {journey.versions.length > 0 && (
                <select
                  aria-label="Journey version"
                  className="journey-version-select"
                  value={journey.selectedVersion?.id ?? ""}
                  onChange={(e) => void loadJourney(e.target.value)}
                >
                  {journey.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber} ({v.status})
                    </option>
                  ))}
                </select>
              )}
              {dirty && (
                <span className="journey-dirty-pill">Unsaved changes</span>
              )}
            </div>
          </div>
        </div>

        <div className="journey-topbar-actions">
          {isDraft ? (
            <>
              <Button
                onClick={() => void saveDraft(false)}
                disabled={Boolean(busy) || !dirty}
              >
                <Save size={15} />{" "}
                {busy === "save" ? "Saving..." : "Save draft"}
              </Button>
              <Button
                onClick={() => void handleValidate()}
                disabled={Boolean(busy)}
              >
                <ShieldCheck size={15} /> Validate
              </Button>
              <Button
                variant="primary"
                onClick={() => void handlePublish()}
                disabled={Boolean(busy)}
              >
                <Rocket size={15} />{" "}
                {busy === "publish" ? "Publishing..." : "Publish"}
              </Button>
            </>
          ) : (
            <>
              <Button
                onClick={() => void startNewDraft()}
                disabled={Boolean(busy)}
              >
                <Edit3 size={15} /> Edit draft
              </Button>
              {journey.status === "active" && (
                <>
                  <Button
                    onClick={() => void handleStatusAction("pause")}
                    disabled={Boolean(busy)}
                  >
                    <Pause size={15} /> Pause
                  </Button>
                  <Button
                    onClick={() => void handleStatusAction("drain")}
                    disabled={Boolean(busy)}
                  >
                    <StopCircle size={15} /> Stop new entries
                  </Button>
                </>
              )}
              {(journey.status === "paused" ||
                journey.status === "draining") && (
                <Button
                  variant="primary"
                  onClick={() => void handleStatusAction("resume")}
                  disabled={Boolean(busy)}
                >
                  <Play size={15} /> Resume
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {notice && (
        <Notice message={notice.text} success={notice.kind === "ok"} />
      )}
      {journey.lastError && (
        <Notice message={`Last background check error: ${journey.lastError}`} />
      )}
      {isDraft && errorIssues.length > 0 && (
        <div className="journey-validation-banner">
          <AlertTriangle size={16} />
          <div>
            <strong>Before publishing ({errorIssues.length}):</strong>
            <ul>
              {errorIssues.slice(0, 4).map((issue, i) => (
                <li key={i}>
                  {issue.stepId ? (
                    <button
                      type="button"
                      className="journey-link-btn"
                      onClick={() => {
                        setTab("flow");
                        setSelectedId(issue.stepId!);
                      }}
                    >
                      {issue.message}
                    </button>
                  ) : (
                    issue.message
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="journey-nav-tabs" role="tablist">
        {(
          [
            ["flow", "Flow builder", GitBranch],
            ["settings", "Settings & guardrails", Settings],
            ["enrollments", "Enrollments", Users],
            ["results", "Results", Sparkles],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`journey-tab${tab === key ? " active" : ""}`}
            onClick={() => setTab(key)}
          >
            <Icon size={15} /> {label}
          </button>
        ))}
      </div>

      {tab === "flow" && (
        <div className="journey-builder-layout">
          <div
            className="journey-canvas"
            onClick={(e) => {
              if (e.target === e.currentTarget) setAddMenuKey(null);
            }}
          >
            {!isDraft && (
              <div className="journey-readonly-bar">
                Viewing published v{journey.selectedVersion?.versionNumber}.
                Click <strong>Edit draft</strong> to make changes without
                disrupting in-flight contacts.
              </div>
            )}

            <div className="journey-tree">
              <div
                role="button"
                tabIndex={0}
                className={`journey-node journey-node-trigger${selectedId === "__trigger__" ? " selected" : ""}`}
                onClick={() => {
                  setSelectedId("__trigger__");
                  setAddMenuKey(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ")
                    setSelectedId("__trigger__");
                }}
              >
                <div className="journey-node-head">
                  <span className="journey-node-icon">
                    <Zap size={16} />
                  </span>
                  <div className="journey-node-titles">
                    <span className="journey-node-kind">Entry trigger</span>
                    <strong>
                      {trigger.type === "audience"
                        ? "Audience membership"
                        : trigger.type === "contact_mirror_rule"
                          ? "Salesforce Contact fields"
                          : trigger.type === "funraisin_registration"
                            ? "Funraisin registration"
                            : trigger.type === "funraisin_donation"
                              ? "Funraisin donation"
                              : trigger.type === "campaign_engagement"
                                ? "Campaign open / click"
                                : "Manual / Test only"}
                    </strong>
                  </div>
                </div>
                <div className="journey-node-summary">
                  {summarizeTrigger(trigger, options)}
                </div>
              </div>

              {renderAddSlot({ kind: "entry" }, "entry")}
              {entryStepId ? (
                renderChain(entryStepId)
              ) : (
                <div className="journey-end-pill">
                  Click + above to add your first step
                </div>
              )}
            </div>
          </div>

          <aside className="card journey-inspector">
            {selectedId === "__trigger__" ? (
              <div className="journey-inspector-body">
                <h2>Entry trigger</h2>
                <p>Choose what enrolls a contact into this journey.</p>

                <label>
                  Trigger type
                  <select
                    disabled={!isDraft}
                    value={trigger.type}
                    onChange={(e) => {
                      const nextType = e.target.value as JourneyTrigger["type"];
                      if (nextType === "audience")
                        setTrigger({
                          type: "audience",
                          audienceId: "",
                          mode: "ongoing",
                        });
                      else if (nextType === "contact_mirror_rule")
                        setTrigger({
                          type: "contact_mirror_rule",
                          rules: EMPTY_RULES,
                          enrollExisting: false,
                        });
                      else if (nextType === "funraisin_registration")
                        setTrigger({
                          type: "funraisin_registration",
                          eventIds: [],
                          paidOnly: true,
                          enrollExisting: false,
                        });
                      else if (nextType === "funraisin_donation")
                        setTrigger({
                          type: "funraisin_donation",
                          eventIds: [],
                          minAmount: null,
                          maxAmount: null,
                          enrollExisting: false,
                        });
                      else if (nextType === "campaign_engagement")
                        setTrigger({
                          type: "campaign_engagement",
                          campaignId: "",
                          event: "clicked",
                          linkUrl: null,
                          includeAppleMpp: false,
                          enrollExisting: false,
                        });
                      else setTrigger({ type: "manual" });
                      setDirty(true);
                    }}
                  >
                    <option value="audience">Audience membership</option>
                    <option value="contact_mirror_rule">
                      Salesforce Contact field rule (incl. custom fields)
                    </option>
                    <option value="funraisin_registration">
                      Funraisin event registration
                    </option>
                    <option value="funraisin_donation">
                      Funraisin donation received
                    </option>
                    <option value="campaign_engagement">
                      Email engagement (Campaign open or click)
                    </option>
                    <option value="manual">
                      Manual / Test enrollment only
                    </option>
                  </select>
                </label>

                {trigger.type === "audience" && (
                  <>
                    <label>
                      Audience
                      <select
                        disabled={!isDraft}
                        value={trigger.audienceId}
                        onChange={(e) => {
                          setTrigger({
                            ...trigger,
                            audienceId: e.target.value,
                          });
                          setDirty(true);
                        }}
                      >
                        <option value="">Choose an audience...</option>
                        {(options?.audiences ?? []).map((aud) => (
                          <option key={aud.id} value={aud.id}>
                            {aud.name} ({aud.sourceType})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Enrollment mode
                      <select
                        disabled={!isDraft}
                        value={trigger.mode}
                        onChange={(e) => {
                          setTrigger({
                            ...trigger,
                            mode: e.target.value as "ongoing" | "once",
                          });
                          setDirty(true);
                        }}
                      >
                        <option value="ongoing">
                          Ongoing — enroll current and future members
                        </option>
                        <option value="once">
                          One-time — enroll current snapshot once on publish
                        </option>
                      </select>
                    </label>
                  </>
                )}

                {trigger.type === "contact_mirror_rule" && (
                  <>
                    {options && !options.mirrorReady && (
                      <Notice message="Complete an initial Salesforce Contact Mirror sync on the Contacts page to evaluate Contact field triggers." />
                    )}
                    <div className="journey-embedded-qb">
                      <ContactQueryBuilder
                        key={`trigger-qb-${journey.selectedVersion?.id}`}
                        mirrorOnly={true}
                        allowedFields={options?.mirrorFields}
                        initialRules={trigger.rules}
                        title="Contact field criteria"
                        description="Matches mirrored Salesforce Contact fields (including custom fields)."
                        onRulesChange={(rules) => {
                          if (!isDraft) return;
                          setTrigger({ ...trigger, rules });
                          setDirty(true);
                        }}
                      />
                    </div>
                    <label className="journey-checkbox">
                      <input
                        type="checkbox"
                        disabled={!isDraft}
                        checked={trigger.enrollExisting}
                        onChange={(e) => {
                          setTrigger({
                            ...trigger,
                            enrollExisting: e.target.checked,
                          });
                          setDirty(true);
                        }}
                      />
                      <span>
                        Also enroll contacts who already match on publish (off =
                        only newly updated/created matches)
                      </span>
                    </label>
                  </>
                )}

                {trigger.type === "funraisin_registration" && (
                  <>
                    <label>
                      Filter by Funraisin events (leave none selected for all)
                      <select
                        multiple
                        size={5}
                        disabled={!isDraft}
                        value={trigger.eventIds}
                        onChange={(e) => {
                          const ids = Array.from(
                            e.target.selectedOptions,
                            (o) => o.value,
                          );
                          setTrigger({ ...trigger, eventIds: ids });
                          setDirty(true);
                        }}
                      >
                        {(options?.funraisinEvents ?? []).map((ev) => (
                          <option key={ev.id} value={ev.id}>
                            {ev.name}
                            {ev.eventDate
                              ? ` (${ev.eventDate.slice(0, 10)})`
                              : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="journey-checkbox">
                      <input
                        type="checkbox"
                        disabled={!isDraft}
                        checked={trigger.paidOnly}
                        onChange={(e) => {
                          setTrigger({
                            ...trigger,
                            paidOnly: e.target.checked,
                          });
                          setDirty(true);
                        }}
                      />
                      <span>Paid registrations only</span>
                    </label>
                    <label className="journey-checkbox">
                      <input
                        type="checkbox"
                        disabled={!isDraft}
                        checked={trigger.enrollExisting}
                        onChange={(e) => {
                          setTrigger({
                            ...trigger,
                            enrollExisting: e.target.checked,
                          });
                          setDirty(true);
                        }}
                      />
                      <span>Include existing registrations on publish</span>
                    </label>
                  </>
                )}

                {trigger.type === "funraisin_donation" && (
                  <>
                    <label>
                      Filter by Funraisin events (optional)
                      <select
                        multiple
                        size={4}
                        disabled={!isDraft}
                        value={trigger.eventIds}
                        onChange={(e) => {
                          const ids = Array.from(
                            e.target.selectedOptions,
                            (o) => o.value,
                          );
                          setTrigger({ ...trigger, eventIds: ids });
                          setDirty(true);
                        }}
                      >
                        {(options?.funraisinEvents ?? []).map((ev) => (
                          <option key={ev.id} value={ev.id}>
                            {ev.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="journey-two-col">
                      <label>
                        Min amount ($)
                        <input
                          type="number"
                          min={0}
                          disabled={!isDraft}
                          value={trigger.minAmount ?? ""}
                          onChange={(e) => {
                            setTrigger({
                              ...trigger,
                              minAmount: e.target.value
                                ? Number(e.target.value)
                                : null,
                            });
                            setDirty(true);
                          }}
                        />
                      </label>
                      <label>
                        Max amount ($)
                        <input
                          type="number"
                          min={0}
                          disabled={!isDraft}
                          value={trigger.maxAmount ?? ""}
                          onChange={(e) => {
                            setTrigger({
                              ...trigger,
                              maxAmount: e.target.value
                                ? Number(e.target.value)
                                : null,
                            });
                            setDirty(true);
                          }}
                        />
                      </label>
                    </div>
                    <label className="journey-checkbox">
                      <input
                        type="checkbox"
                        disabled={!isDraft}
                        checked={trigger.enrollExisting}
                        onChange={(e) => {
                          setTrigger({
                            ...trigger,
                            enrollExisting: e.target.checked,
                          });
                          setDirty(true);
                        }}
                      />
                      <span>Include existing donations on publish</span>
                    </label>
                  </>
                )}

                {trigger.type === "campaign_engagement" && (
                  <>
                    <label>
                      Sent campaign
                      <select
                        disabled={!isDraft}
                        value={trigger.campaignId}
                        onChange={(e) => {
                          setTrigger({
                            ...trigger,
                            campaignId: e.target.value,
                          });
                          setDirty(true);
                        }}
                      >
                        <option value="">Choose a sent campaign...</option>
                        {(options?.sentCampaigns ?? []).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Engagement event
                      <select
                        disabled={!isDraft}
                        value={trigger.event}
                        onChange={(e) => {
                          setTrigger({
                            ...trigger,
                            event: e.target.value as "opened" | "clicked",
                          });
                          setDirty(true);
                        }}
                      >
                        <option value="clicked">Clicked a link</option>
                        <option value="opened">Opened email</option>
                      </select>
                    </label>
                    {trigger.event === "clicked" && (
                      <label>
                        Link URL contains (optional)
                        <input
                          disabled={!isDraft}
                          value={trigger.linkUrl ?? ""}
                          placeholder="e.g. donate or bloodylongwalk"
                          onChange={(e) => {
                            setTrigger({
                              ...trigger,
                              linkUrl: e.target.value || null,
                            });
                            setDirty(true);
                          }}
                        />
                      </label>
                    )}
                    {trigger.event === "opened" && (
                      <label className="journey-checkbox">
                        <input
                          type="checkbox"
                          disabled={!isDraft}
                          checked={Boolean(trigger.includeAppleMpp)}
                          onChange={(e) => {
                            setTrigger({
                              ...trigger,
                              includeAppleMpp: e.target.checked,
                            });
                            setDirty(true);
                          }}
                        />
                        <span>Include Apple Mail Privacy Protection opens</span>
                      </label>
                    )}
                    <label className="journey-checkbox">
                      <input
                        type="checkbox"
                        disabled={!isDraft}
                        checked={trigger.enrollExisting}
                        onChange={(e) => {
                          setTrigger({
                            ...trigger,
                            enrollExisting: e.target.checked,
                          });
                          setDirty(true);
                        }}
                      />
                      <span>
                        Also enroll recipients who already opened/clicked
                      </span>
                    </label>
                  </>
                )}

                <div className="journey-inspector-divider" />
                <h3>Quick test run</h3>
                <p>
                  Enroll a single internal address to test this version right
                  now.
                </p>
                <div className="journey-inline-action">
                  <input
                    type="email"
                    value={enrollEmailInput}
                    onChange={(e) => setEnrollEmailInput(e.target.value)}
                    placeholder="you@mito.org.au"
                  />
                  <Button
                    onClick={() => void handleTestOrManualEnroll(true)}
                    disabled={Boolean(busy) || !enrollEmailInput.trim()}
                  >
                    <Send size={14} /> Test enroll
                  </Button>
                </div>
              </div>
            ) : selectedStep ? (
              <div className="journey-inspector-body">
                <div className="journey-inspector-head">
                  <h2>{selectedStep.label}</h2>
                  {isDraft && (
                    <button
                      type="button"
                      className="btn-icon danger"
                      title="Delete step"
                      onClick={() => deleteStep(selectedStep.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>

                <label>
                  Step label
                  <input
                    disabled={!isDraft}
                    value={selectedStep.label}
                    onChange={(e) =>
                      updateStep(selectedStep.id, (s) => ({
                        ...s,
                        label: e.target.value,
                      }))
                    }
                  />
                </label>

                {selectedStep.type === "send_email" && (
                  <>
                    <div className="journey-email-cta">
                      <Button
                        variant="primary"
                        onClick={() => void openEmailEditor(selectedStep.id)}
                      >
                        <Edit3 size={15} /> Design email in editor
                      </Button>
                      {isDraft && (
                        <Button
                          onClick={() =>
                            void openEmailEditor(selectedStep.id, true)
                          }
                        >
                          <Sparkles size={15} /> Build with AI Assistant
                        </Button>
                      )}
                    </div>

                    {isDraft && (options?.templates?.length ?? 0) > 0 && (
                      <label>
                        Start from existing template
                        <div className="journey-inline-action">
                          <select
                            value={selectedTemplateId}
                            disabled={Boolean(busy)}
                            onChange={(e) =>
                              setSelectedTemplateId(e.target.value)
                            }
                          >
                            <option value="">Choose a saved template...</option>
                            {(options?.templates ?? []).map((tpl) => (
                              <option key={tpl.id} value={tpl.id}>
                                {tpl.name}
                              </option>
                            ))}
                          </select>
                          <Button
                            disabled={!selectedTemplateId || Boolean(busy)}
                            onClick={() =>
                              void applyTemplateToStep(
                                selectedStep.id,
                                selectedTemplateId,
                                false,
                              )
                            }
                          >
                            Apply
                          </Button>
                        </div>
                        <small>
                          Replaces this email&apos;s design with the selected
                          template.
                        </small>
                      </label>
                    )}

                    {emailMeta ? (
                      <>
                        <label>
                          Subject line
                          <input
                            disabled={!isDraft}
                            value={emailMeta.subject}
                            placeholder="e.g. Welcome to Mito Foundation, {{contact.FirstName|there}}"
                            onChange={(e) =>
                              void saveEmailQuickMeta({
                                subject: e.target.value,
                              })
                            }
                          />
                        </label>
                        <label>
                          Sender preset
                          <select
                            disabled={!isDraft}
                            value={
                              SENDER_PRESETS.find(
                                (p) => p.fromEmail === emailMeta.fromEmail,
                              )?.id ?? ""
                            }
                            onChange={(e) => {
                              const preset = SENDER_PRESETS.find(
                                (p) => p.id === e.target.value,
                              );
                              if (!preset) return;
                              void saveEmailQuickMeta({
                                fromName: preset.fromName,
                                fromEmail: preset.fromEmail,
                                replyToEmail: preset.replyToEmail,
                              });
                            }}
                          >
                            <option value="">Custom sender</option>
                            {SENDER_PRESETS.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.label} ({p.fromEmail})
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="journey-two-col">
                          <label>
                            From name
                            <input
                              disabled={!isDraft}
                              value={emailMeta.fromName}
                              onChange={(e) =>
                                void saveEmailQuickMeta({
                                  fromName: e.target.value,
                                })
                              }
                            />
                          </label>
                          <label>
                            From email
                            <input
                              disabled={!isDraft}
                              value={emailMeta.fromEmail}
                              onChange={(e) =>
                                void saveEmailQuickMeta({
                                  fromEmail: e.target.value,
                                })
                              }
                            />
                          </label>
                        </div>
                        <label>
                          Reply-To email
                          <input
                            disabled={!isDraft}
                            value={emailMeta.replyToEmail}
                            onChange={(e) =>
                              void saveEmailQuickMeta({
                                replyToEmail: e.target.value,
                              })
                            }
                          />
                        </label>
                        <label>
                          Preference category (optional)
                          <select
                            disabled={!isDraft}
                            value={emailMeta.preferenceCategoryId ?? ""}
                            onChange={(e) =>
                              void saveEmailQuickMeta({
                                preferenceCategoryId: e.target.value || null,
                              })
                            }
                          >
                            <option value="">None (global marketing)</option>
                            {(options?.preferenceCategories ?? []).map(
                              (cat) => (
                                <option key={cat.id} value={cat.id}>
                                  {cat.title}
                                </option>
                              ),
                            )}
                          </select>
                        </label>
                        <label className="journey-checkbox">
                          <input
                            type="checkbox"
                            disabled={!isDraft}
                            checked={emailMeta.serviceNotice}
                            onChange={(e) =>
                              void saveEmailQuickMeta({
                                serviceNotice: e.target.checked,
                              })
                            }
                          />
                          <span>
                            Service notice (essential non-promotional message;
                            bypasses marketing opt-out)
                          </span>
                        </label>

                        <div className="journey-inspector-divider" />
                        <label>
                          Send single email test
                          <div className="journey-inline-action">
                            <input
                              type="email"
                              value={testRecipient}
                              onChange={(e) => setTestRecipient(e.target.value)}
                            />
                            <Button
                              disabled={Boolean(busy) || !testRecipient.trim()}
                              onClick={async () => {
                                setBusy("email_test");
                                setNotice(null);
                                try {
                                  await api(
                                    `journeys/${id}/emails/${emailMeta.id}/test-send`,
                                    "POST",
                                    { recipient: testRecipient.trim() },
                                  );
                                  setNotice({
                                    kind: "ok",
                                    text: `Test email sent to ${testRecipient.trim()}.`,
                                  });
                                } catch (e) {
                                  setNotice({
                                    kind: "error",
                                    text: (e as Error).message,
                                  });
                                } finally {
                                  setBusy("");
                                }
                              }}
                            >
                              Send test
                            </Button>
                          </div>
                        </label>
                      </>
                    ) : (
                      <p>
                        Save draft to initialise this email&apos;s settings and
                        open it in the editor.
                      </p>
                    )}
                  </>
                )}

                {selectedStep.type === "wait_duration" && (
                  <>
                    <div className="journey-two-col">
                      <label>
                        Duration
                        <input
                          type="number"
                          min={1}
                          max={365}
                          disabled={!isDraft}
                          value={selectedStep.amount}
                          onChange={(e) => {
                            const amount = Math.max(
                              1,
                              Math.min(365, Number(e.target.value) || 1),
                            );
                            updateStep(selectedStep.id, (s) =>
                              s.type === "wait_duration"
                                ? {
                                    ...s,
                                    amount,
                                    label: `Wait ${amount} ${s.unit}`,
                                  }
                                : s,
                            );
                          }}
                        />
                      </label>
                      <label>
                        Unit
                        <select
                          disabled={!isDraft}
                          value={selectedStep.unit}
                          onChange={(e) => {
                            const unit = e.target.value as
                              "minutes" | "hours" | "days" | "weeks";
                            updateStep(selectedStep.id, (s) =>
                              s.type === "wait_duration"
                                ? {
                                    ...s,
                                    unit,
                                    label: `Wait ${s.amount} ${unit}`,
                                  }
                                : s,
                            );
                          }}
                        >
                          <option value="minutes">Minutes</option>
                          <option value="hours">Hours</option>
                          <option value="days">Days</option>
                          <option value="weeks">Weeks</option>
                        </select>
                      </label>
                    </div>
                    <label className="journey-checkbox">
                      <input
                        type="checkbox"
                        disabled={!isDraft}
                        checked={selectedStep.respectSendWindow}
                        onChange={(e) =>
                          updateStep(selectedStep.id, (s) =>
                            s.type === "wait_duration"
                              ? { ...s, respectSendWindow: e.target.checked }
                              : s,
                          )
                        }
                      />
                      <span>
                        Hold until next allowed Send Window / Quiet Hours slot
                      </span>
                    </label>
                  </>
                )}

                {selectedStep.type === "wait_until_date" && (
                  <>
                    <label>
                      Date mode
                      <select
                        disabled={!isDraft}
                        value={selectedStep.mode}
                        onChange={(e) =>
                          updateStep(selectedStep.id, (s) =>
                            s.type === "wait_until_date"
                              ? {
                                  ...s,
                                  mode: e.target.value as
                                    "fixed" | "event_relative",
                                }
                              : s,
                          )
                        }
                      >
                        <option value="fixed">Specific calendar date</option>
                        <option value="event_relative">
                          Relative to Funraisin event date
                        </option>
                      </select>
                    </label>
                    {selectedStep.mode === "fixed" ? (
                      <label>
                        Target date
                        <input
                          type="date"
                          disabled={!isDraft}
                          value={selectedStep.fixedDate ?? ""}
                          onChange={(e) =>
                            updateStep(selectedStep.id, (s) =>
                              s.type === "wait_until_date"
                                ? { ...s, fixedDate: e.target.value }
                                : s,
                            )
                          }
                        />
                      </label>
                    ) : (
                      <label>
                        Days relative to event (-7 = 7 days before, +1 = 1 day
                        after)
                        <input
                          type="number"
                          min={-365}
                          max={365}
                          disabled={!isDraft}
                          value={selectedStep.relativeDays ?? -7}
                          onChange={(e) =>
                            updateStep(selectedStep.id, (s) =>
                              s.type === "wait_until_date"
                                ? {
                                    ...s,
                                    relativeDays: Number(e.target.value) || 0,
                                  }
                                : s,
                            )
                          }
                        />
                      </label>
                    )}
                    <div className="journey-two-col">
                      <label>
                        Local time
                        <input
                          type="time"
                          disabled={!isDraft}
                          value={selectedStep.localTime}
                          onChange={(e) =>
                            updateStep(selectedStep.id, (s) =>
                              s.type === "wait_until_date"
                                ? { ...s, localTime: e.target.value || "09:00" }
                                : s,
                            )
                          }
                        />
                      </label>
                      <label>
                        Time zone
                        <select
                          disabled={!isDraft}
                          value={
                            selectedStep.timeZone ||
                            options?.timeZone ||
                            defaultTimeZone
                          }
                          onChange={(e) =>
                            updateStep(selectedStep.id, (s) =>
                              s.type === "wait_until_date"
                                ? { ...s, timeZone: e.target.value }
                                : s,
                            )
                          }
                        >
                          {timeZones.map((tz) => (
                            <option key={tz} value={tz}>
                              {tz}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </>
                )}

                {selectedStep.type === "condition_split" && (
                  <>
                    <label>
                      Branch condition
                      <select
                        disabled={!isDraft}
                        value={selectedStep.condition.kind}
                        onChange={(e) => {
                          const kind = e.target
                            .value as JourneyCondition["kind"];
                          let nextCond: JourneyCondition;
                          if (kind === "prior_email_engagement") {
                            nextCond = {
                              kind: "prior_email_engagement",
                              stepId: emailSteps[0]?.id ?? "",
                              event: "opened",
                              includeAppleMpp: false,
                            };
                          } else if (kind === "contact_mirror_rule") {
                            nextCond = {
                              kind: "contact_mirror_rule",
                              rules: EMPTY_RULES,
                            };
                          } else if (kind === "audience_member") {
                            nextCond = {
                              kind: "audience_member",
                              audienceId: "",
                              inAudience: true,
                            };
                          } else {
                            nextCond = {
                              kind: "preference_category",
                              categoryId: "",
                              optedIn: true,
                            };
                          }
                          updateStep(selectedStep.id, (s) =>
                            s.type === "condition_split"
                              ? { ...s, condition: nextCond }
                              : s,
                          );
                        }}
                      >
                        <option value="prior_email_engagement">
                          Opened / clicked earlier journey email
                        </option>
                        <option value="contact_mirror_rule">
                          Salesforce Contact field rule
                        </option>
                        <option value="audience_member">
                          Audience membership
                        </option>
                        <option value="preference_category">
                          Email preference category
                        </option>
                      </select>
                    </label>

                    {selectedStep.condition.kind ===
                      "prior_email_engagement" && (
                      <>
                        <label>
                          Email step
                          <select
                            disabled={!isDraft}
                            value={selectedStep.condition.stepId}
                            onChange={(e) =>
                              updateStep(selectedStep.id, (s) =>
                                s.type === "condition_split" &&
                                s.condition.kind === "prior_email_engagement"
                                  ? {
                                      ...s,
                                      condition: {
                                        ...s.condition,
                                        stepId: e.target.value,
                                      },
                                    }
                                  : s,
                              )
                            }
                          >
                            <option value="">Choose an email step...</option>
                            {emailSteps.map((es) => (
                              <option key={es.id} value={es.id}>
                                {es.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Event
                          <select
                            disabled={!isDraft}
                            value={selectedStep.condition.event}
                            onChange={(e) =>
                              updateStep(selectedStep.id, (s) =>
                                s.type === "condition_split" &&
                                s.condition.kind === "prior_email_engagement"
                                  ? {
                                      ...s,
                                      condition: {
                                        ...s.condition,
                                        event: e.target.value as
                                          "opened" | "clicked",
                                      },
                                    }
                                  : s,
                              )
                            }
                          >
                            <option value="opened">Opened email</option>
                            <option value="clicked">Clicked any link</option>
                          </select>
                        </label>
                        {selectedStep.condition.event === "opened" && (
                          <label className="journey-checkbox">
                            <input
                              type="checkbox"
                              disabled={!isDraft}
                              checked={Boolean(
                                selectedStep.condition.includeAppleMpp,
                              )}
                              onChange={(e) =>
                                updateStep(selectedStep.id, (s) =>
                                  s.type === "condition_split" &&
                                  s.condition.kind === "prior_email_engagement"
                                    ? {
                                        ...s,
                                        condition: {
                                          ...s.condition,
                                          includeAppleMpp: e.target.checked,
                                        },
                                      }
                                    : s,
                                )
                              }
                            />
                            <span>
                              Count Apple Mail Privacy Protection proxy opens
                            </span>
                          </label>
                        )}
                      </>
                    )}

                    {selectedStep.condition.kind === "contact_mirror_rule" && (
                      <div className="journey-embedded-qb">
                        <ContactQueryBuilder
                          key={`split-qb-${selectedStep.id}`}
                          mirrorOnly={true}
                          allowedFields={options?.mirrorFields}
                          initialRules={selectedStep.condition.rules}
                          title="Yes branch rules"
                          description="Evaluated live against the Contact mirror when the contact reaches this split."
                          onRulesChange={(rules) => {
                            if (!isDraft) return;
                            updateStep(selectedStep.id, (s) =>
                              s.type === "condition_split" &&
                              s.condition.kind === "contact_mirror_rule"
                                ? { ...s, condition: { ...s.condition, rules } }
                                : s,
                            );
                          }}
                        />
                      </div>
                    )}

                    {selectedStep.condition.kind === "audience_member" && (
                      <>
                        <label>
                          Audience
                          <select
                            disabled={!isDraft}
                            value={selectedStep.condition.audienceId}
                            onChange={(e) =>
                              updateStep(selectedStep.id, (s) =>
                                s.type === "condition_split" &&
                                s.condition.kind === "audience_member"
                                  ? {
                                      ...s,
                                      condition: {
                                        ...s.condition,
                                        audienceId: e.target.value,
                                      },
                                    }
                                  : s,
                              )
                            }
                          >
                            <option value="">Choose an audience...</option>
                            {(options?.audiences ?? []).map((aud) => (
                              <option key={aud.id} value={aud.id}>
                                {aud.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Match rule
                          <select
                            disabled={!isDraft}
                            value={
                              selectedStep.condition.inAudience ? "in" : "not"
                            }
                            onChange={(e) =>
                              updateStep(selectedStep.id, (s) =>
                                s.type === "condition_split" &&
                                s.condition.kind === "audience_member"
                                  ? {
                                      ...s,
                                      condition: {
                                        ...s.condition,
                                        inAudience: e.target.value === "in",
                                      },
                                    }
                                  : s,
                              )
                            }
                          >
                            <option value="in">Is in audience (Yes)</option>
                            <option value="not">
                              Is not in audience (Yes)
                            </option>
                          </select>
                        </label>
                      </>
                    )}

                    {selectedStep.condition.kind === "preference_category" && (
                      <>
                        <label>
                          Preference category
                          <select
                            disabled={!isDraft}
                            value={selectedStep.condition.categoryId}
                            onChange={(e) =>
                              updateStep(selectedStep.id, (s) =>
                                s.type === "condition_split" &&
                                s.condition.kind === "preference_category"
                                  ? {
                                      ...s,
                                      condition: {
                                        ...s.condition,
                                        categoryId: e.target.value,
                                      },
                                    }
                                  : s,
                              )
                            }
                          >
                            <option value="">Choose a category...</option>
                            {(options?.preferenceCategories ?? []).map(
                              (cat) => (
                                <option key={cat.id} value={cat.id}>
                                  {cat.title}
                                </option>
                              ),
                            )}
                          </select>
                        </label>
                        <label>
                          Preference state
                          <select
                            disabled={!isDraft}
                            value={
                              selectedStep.condition.optedIn ? "in" : "out"
                            }
                            onChange={(e) =>
                              updateStep(selectedStep.id, (s) =>
                                s.type === "condition_split" &&
                                s.condition.kind === "preference_category"
                                  ? {
                                      ...s,
                                      condition: {
                                        ...s.condition,
                                        optedIn: e.target.value === "in",
                                      },
                                    }
                                  : s,
                              )
                            }
                          >
                            <option value="in">Opted in (Yes)</option>
                            <option value="out">Opted out (Yes)</option>
                          </select>
                        </label>
                      </>
                    )}
                  </>
                )}

                {selectedStep.type === "exit" && (
                  <label>
                    Exit reason (logged on enrollment)
                    <input
                      disabled={!isDraft}
                      value={selectedStep.reason ?? ""}
                      onChange={(e) =>
                        updateStep(selectedStep.id, (s) =>
                          s.type === "exit"
                            ? { ...s, reason: e.target.value }
                            : s,
                        )
                      }
                    />
                  </label>
                )}
              </div>
            ) : null}
          </aside>
        </div>
      )}

      {tab === "settings" && (
        <div className="journey-settings-grid">
          <div className="card">
            <h2>General &amp; re-entry</h2>
            <label>
              Journey name
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              Description
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label>
              Re-entry policy
              <select
                value={reentryPolicy}
                onChange={(e) =>
                  setReentryPolicy(e.target.value as ReentryPolicy)
                }
              >
                <option value="once_ever">
                  Once ever (recommended — each contact enters at most once)
                </option>
                <option value="once_active">
                  Once after exiting (can re-enter after completing/exiting)
                </option>
                <option value="cooldown_days">
                  Cooldown period (re-enter after N days)
                </option>
              </select>
            </label>
            {reentryPolicy === "cooldown_days" && (
              <label>
                Cooldown days
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={reentryCooldownDays}
                  onChange={(e) =>
                    setReentryCooldownDays(Number(e.target.value) || 30)
                  }
                />
              </label>
            )}
          </div>

          <div className="card">
            <h2>Send window &amp; quiet hours</h2>
            <p>
              Hold automated sends outside approved hours (also prepares for
              ACMA-compliant SMS quiet hours).
            </p>
            <label className="journey-checkbox">
              <input
                type="checkbox"
                disabled={!isDraft}
                checked={Boolean(sendWindow?.enabled)}
                onChange={(e) => {
                  setSendWindow({
                    enabled: e.target.checked,
                    timeZone:
                      sendWindow?.timeZone ||
                      options?.timeZone ||
                      defaultTimeZone,
                    daysOfWeek: sendWindow?.daysOfWeek || [1, 2, 3, 4, 5],
                    startHour: sendWindow?.startHour ?? 8,
                    endHour: sendWindow?.endHour ?? 19,
                  });
                  setDirty(true);
                }}
              />
              <span>Enforce send window</span>
            </label>
            {sendWindow?.enabled && (
              <>
                <label>
                  Time zone
                  <select
                    disabled={!isDraft}
                    value={sendWindow.timeZone}
                    onChange={(e) => {
                      setSendWindow({
                        ...sendWindow,
                        timeZone: e.target.value,
                      });
                      setDirty(true);
                    }}
                  >
                    {timeZones.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="journey-weekday-row">
                  {WEEKDAYS.map(([dayNum, label]) => {
                    const activeDay = sendWindow.daysOfWeek.includes(dayNum);
                    return (
                      <button
                        key={dayNum}
                        type="button"
                        disabled={!isDraft}
                        className={`journey-day-pill${activeDay ? " active" : ""}`}
                        onClick={() => {
                          const next = activeDay
                            ? sendWindow.daysOfWeek.filter((d) => d !== dayNum)
                            : [...sendWindow.daysOfWeek, dayNum].sort();
                          if (!next.length) return;
                          setSendWindow({ ...sendWindow, daysOfWeek: next });
                          setDirty(true);
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <div className="journey-two-col">
                  <label>
                    Start hour (0–23)
                    <input
                      type="number"
                      min={0}
                      max={23}
                      disabled={!isDraft}
                      value={sendWindow.startHour}
                      onChange={(e) => {
                        setSendWindow({
                          ...sendWindow,
                          startHour: Number(e.target.value) || 0,
                        });
                        setDirty(true);
                      }}
                    />
                  </label>
                  <label>
                    End hour (1–24)
                    <input
                      type="number"
                      min={1}
                      max={24}
                      disabled={!isDraft}
                      value={sendWindow.endHour}
                      onChange={(e) => {
                        setSendWindow({
                          ...sendWindow,
                          endHour: Number(e.target.value) || 19,
                        });
                        setDirty(true);
                      }}
                    />
                  </label>
                </div>
              </>
            )}
          </div>

          <div className="card">
            <h2>Global exit criteria &amp; goal</h2>
            <p>Checked live before every step executes.</p>
            <label className="journey-checkbox">
              <input
                type="checkbox"
                disabled={!isDraft}
                checked={exitRules.exitOnUnsubscribe}
                onChange={(e) => {
                  setExitRules({
                    ...exitRules,
                    exitOnUnsubscribe: e.target.checked,
                  });
                  setDirty(true);
                }}
              />
              <span>
                Immediately exit enrollment if contact unsubscribes, bounces, or
                opts out
              </span>
            </label>
            <label className="journey-checkbox">
              <input
                type="checkbox"
                disabled={!isDraft}
                checked={Boolean(exitRules.exitOnFunraisinDonation?.enabled)}
                onChange={(e) => {
                  setExitRules({
                    ...exitRules,
                    exitOnFunraisinDonation: {
                      enabled: e.target.checked,
                      eventIds:
                        exitRules.exitOnFunraisinDonation?.eventIds ?? [],
                      minAmount:
                        exitRules.exitOnFunraisinDonation?.minAmount ?? null,
                    },
                  });
                  setDirty(true);
                }}
              />
              <span>
                Exit if contact makes a Funraisin donation after entry
              </span>
            </label>
            <label>
              Exit if contact joins audience (optional)
              <select
                multiple
                size={4}
                disabled={!isDraft}
                value={exitRules.exitAudienceIds}
                onChange={(e) => {
                  const ids = Array.from(
                    e.target.selectedOptions,
                    (o) => o.value,
                  );
                  setExitRules({ ...exitRules, exitAudienceIds: ids });
                  setDirty(true);
                }}
              >
                {(options?.audiences ?? []).map((aud) => (
                  <option key={aud.id} value={aud.id}>
                    {aud.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="journey-inspector-divider" />
            <label>
              Goal conversion tracking (optional)
              <select
                disabled={!isDraft}
                value={goal?.type ?? ""}
                onChange={(e) => {
                  const t = e.target.value;
                  if (!t) setGoal(null);
                  else if (t === "audience_member")
                    setGoal({
                      type: "audience_member",
                      audienceId: options?.audiences[0]?.id ?? "",
                    });
                  else if (t === "funraisin_donation")
                    setGoal({
                      type: "funraisin_donation",
                      eventIds: [],
                      minAmount: null,
                    });
                  else setGoal({ type: "email_click", stepId: null });
                  setDirty(true);
                }}
              >
                <option value="">No goal configured</option>
                <option value="funraisin_donation">
                  Made a Funraisin donation
                </option>
                <option value="audience_member">Joined an Audience</option>
                <option value="email_click">
                  Clicked a journey email link
                </option>
              </select>
            </label>
            {goal?.type === "audience_member" && (
              <label>
                Goal audience
                <select
                  disabled={!isDraft}
                  value={goal.audienceId}
                  onChange={(e) => {
                    setGoal({ ...goal, audienceId: e.target.value });
                    setDirty(true);
                  }}
                >
                  {(options?.audiences ?? []).map((aud) => (
                    <option key={aud.id} value={aud.id}>
                      {aud.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <div className="card">
            <h2>Actions</h2>
            <div className="journey-settings-actions">
              <Button
                variant="primary"
                onClick={() => void saveJourneyMeta()}
                disabled={Boolean(busy)}
              >
                <Save size={15} /> Save settings
              </Button>
              <Button
                onClick={() => void handleStatusAction("stop")}
                disabled={Boolean(busy)}
              >
                Cancel active enrollments
              </Button>
              <Button
                onClick={() => void handleStatusAction("archive")}
                disabled={Boolean(busy)}
              >
                Archive journey
              </Button>
            </div>
          </div>
        </div>
      )}

      {tab === "enrollments" && (
        <div className="journey-enrollments-view">
          <div className="card journey-enroll-bar">
            <div className="journey-enroll-form">
              <input
                type="email"
                value={enrollEmailInput}
                onChange={(e) => setEnrollEmailInput(e.target.value)}
                placeholder="email@example.org"
              />
              <Button
                onClick={() => void handleTestOrManualEnroll(true)}
                disabled={Boolean(busy) || !enrollEmailInput.trim()}
              >
                Test enroll
              </Button>
              {journey.activeVersionId && (
                <Button
                  variant="primary"
                  onClick={() => void handleTestOrManualEnroll(false)}
                  disabled={Boolean(busy) || !enrollEmailInput.trim()}
                >
                  Enroll live contact
                </Button>
              )}
            </div>
            <div className="journey-enroll-filters">
              <select
                value={enrollmentFilter}
                onChange={(e) => setEnrollmentFilter(e.target.value)}
              >
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="completed">Completed</option>
                <option value="exited">Exited</option>
                <option value="failed">Failed</option>
                <option value="canceled">Canceled</option>
              </select>
              <input
                value={enrollmentSearch}
                onChange={(e) => setEnrollmentSearch(e.target.value)}
                placeholder="Filter by email or name..."
              />
              <label className="journey-checkbox inline">
                <input
                  type="checkbox"
                  checked={includeTest}
                  onChange={(e) => setIncludeTest(e.target.checked)}
                />
                <span>Show test runs</span>
              </label>
            </div>
          </div>

          <div className="journey-enroll-split">
            <div className="card">
              {!enrollments ? (
                <Loading />
              ) : !enrollments.rows.length ? (
                <p>No enrollments match the current filter.</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Contact</th>
                      <th>Status</th>
                      <th>Step</th>
                      <th>Next run</th>
                      <th>Entered</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {enrollments.rows.map((row) => (
                      <tr
                        key={row.id}
                        className={
                          inspectedEnrollment?.id === row.id ? "selected" : ""
                        }
                      >
                        <td>
                          <strong>
                            {[row.person.firstName, row.person.lastName]
                              .filter(Boolean)
                              .join(" ") || row.email}
                          </strong>
                          <div>
                            <small>
                              {row.email}
                              {row.isTest ? " · TEST" : ""}
                            </small>
                          </div>
                        </td>
                        <td>
                          <span
                            className={`badge${
                              row.status === "completed"
                                ? " green"
                                : row.status === "active"
                                  ? " amber"
                                  : ""
                            }`}
                          >
                            {row.status}
                          </span>
                          {row.goalAchievedAt && (
                            <span
                              className="badge green"
                              style={{ marginLeft: 4 }}
                            >
                              Goal
                            </span>
                          )}
                        </td>
                        <td>
                          {row.currentStepId
                            ? stepMap.get(row.currentStepId)?.label ||
                              row.currentStepId
                            : row.exitReason || "Done"}
                        </td>
                        <td>
                          {row.status === "active"
                            ? formatDate(row.nextRunAt)
                            : "—"}
                        </td>
                        <td>{formatDate(row.enteredAt)}</td>
                        <td className="journey-row-btns">
                          <Button
                            onClick={async () => {
                              const detail = await api(
                                `journeys/${id}/enrollments/${row.id}`,
                              );
                              setInspectedEnrollment(detail);
                            }}
                          >
                            Log
                          </Button>
                          {row.isTest && row.status === "active" && (
                            <Button
                              onClick={() => void handleAdvanceTest(row.id)}
                              disabled={busy === `adv_${row.id}`}
                              title="Skip wait timer and run next step immediately"
                            >
                              <FastForward size={13} /> Advance
                            </Button>
                          )}
                          {row.status === "active" && (
                            <Button
                              onClick={() => void handleExitEnrollment(row.id)}
                              disabled={busy === `exit_${row.id}`}
                            >
                              Exit
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {inspectedEnrollment && (
              <div className="card journey-enrollment-detail">
                <div className="journey-inspector-head">
                  <div>
                    <h3>{inspectedEnrollment.email}</h3>
                    <small>
                      v{inspectedEnrollment.version.versionNumber} ·{" "}
                      {inspectedEnrollment.status}
                      {inspectedEnrollment.exitReason
                        ? ` (${inspectedEnrollment.exitReason})`
                        : ""}
                    </small>
                  </div>
                  {inspectedEnrollment.isTest &&
                    inspectedEnrollment.status === "active" && (
                      <Button
                        variant="primary"
                        onClick={() =>
                          void handleAdvanceTest(inspectedEnrollment.id)
                        }
                        disabled={Boolean(busy)}
                      >
                        <FastForward size={14} /> Advance now
                      </Button>
                    )}
                </div>
                {inspectedEnrollment.lastError && (
                  <Notice message={inspectedEnrollment.lastError} />
                )}
                <h4>Execution timeline</h4>
                <ol className="journey-timeline">
                  {inspectedEnrollment.stepLogs.map((log) => (
                    <li key={log.id}>
                      <strong>{log.outcome.replaceAll("_", " ")}</strong>
                      <span>{log.detail || log.stepId}</span>
                      <small>{formatDate(log.createdAt)}</small>
                    </li>
                  ))}
                </ol>
                {inspectedEnrollment.deliveries.length > 0 && (
                  <>
                    <h4>Deliveries</h4>
                    <ul className="journey-delivery-list">
                      {inspectedEnrollment.deliveries.map((d) => (
                        <li key={d.id}>
                          <strong>{d.subject || d.stepId}</strong>
                          <small>
                            Status: {d.status}
                            {d.deliveredAt ? " · Delivered" : ""}
                            {d.openedAt ? " · Opened" : ""}
                            {d.clickedAt ? " · Clicked" : ""}
                            {d.unsubscribedAt ? " · Unsubscribed" : ""}
                          </small>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "results" && (
        <div className="journey-results-view">
          {!results || !results.summary ? (
            <Loading />
          ) : (
            <>
              <div className="journey-kpi-grid">
                <div className="card">
                  <small>Total entered</small>
                  <strong>
                    {results.summary.totalEntered.toLocaleString()}
                  </strong>
                </div>
                <div className="card">
                  <small>Currently active</small>
                  <strong>{results.summary.active.toLocaleString()}</strong>
                </div>
                <div className="card">
                  <small>Completed</small>
                  <strong>{results.summary.completed.toLocaleString()}</strong>
                </div>
                <div className="card">
                  <small>Exited early</small>
                  <strong>{results.summary.exited.toLocaleString()}</strong>
                </div>
                <div className="card">
                  <small>Goal conversions</small>
                  <strong>
                    <CheckCircle2 size={16} />{" "}
                    {results.summary.goals.toLocaleString()}
                  </strong>
                </div>
              </div>

              <div className="card">
                <h2>Email step performance (v{results.versionNumber})</h2>
                {!results.steps.length ? (
                  <p>No email steps in this version.</p>
                ) : (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Step</th>
                        <th>Sent</th>
                        <th>Delivered</th>
                        <th>Opens (Human)</th>
                        <th>Apple MPP</th>
                        <th>Clicks</th>
                        <th>Bounced</th>
                        <th>Unsubscribed</th>
                        <th>Skipped</th>
                      </tr>
                    </thead>
                    <tbody>
                      {results.steps.map((s) => (
                        <tr key={s.stepId}>
                          <td>
                            <strong>{s.label}</strong>
                            <div>
                              <small>{s.subject || "No subject"}</small>
                            </div>
                          </td>
                          <td>{s.sent.toLocaleString()}</td>
                          <td>{s.delivered.toLocaleString()}</td>
                          <td>
                            {s.opened.toLocaleString()} ({s.openRate}%)
                          </td>
                          <td>{s.proxyOpened.toLocaleString()}</td>
                          <td>
                            {s.clicked.toLocaleString()} ({s.clickRate}%)
                          </td>
                          <td>{s.bounced.toLocaleString()}</td>
                          <td>{s.unsubscribed.toLocaleString()}</td>
                          <td>{s.skipped.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
