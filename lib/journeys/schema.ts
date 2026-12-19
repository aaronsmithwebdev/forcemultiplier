import { z } from "zod";
import type { QueryFilter, QueryGroup } from "../query-builder";
import { defaultTimeZone, timeZones } from "../time-zone";

export const JOURNEY_STATUSES = [
  "draft",
  "active",
  "paused",
  "draining",
  "archived",
] as const;
export type JourneyStatus = (typeof JOURNEY_STATUSES)[number];

export const REENTRY_POLICIES = [
  "once_ever",
  "once_active",
  "cooldown_days",
] as const;
export type ReentryPolicy = (typeof REENTRY_POLICIES)[number];

export const JOURNEY_CHANNELS = ["email", "sms"] as const;
export type JourneyChannel = (typeof JOURNEY_CHANNELS)[number];

export const EMPTY_QUERY_GROUP: QueryGroup = {
  conjunction: "AND",
  items: [],
};

const queryFilterSchema: z.ZodType<QueryFilter> = z.object({
  field: z.string().trim().min(1).max(100),
  type: z.string().trim().min(1).max(40),
  operator: z.string().trim().min(1).max(40),
  value: z.string().max(200),
  conjunction: z.enum(["AND", "OR"]),
});

export const queryGroupSchema: z.ZodType<QueryGroup> = z.lazy(() =>
  z.object({
    conjunction: z.enum(["AND", "OR"]),
    items: z.array(z.union([queryFilterSchema, queryGroupSchema])).max(20),
  }),
);

const stepIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid step ID.");

const numericIdSchema = z.string().regex(/^[1-9]\d*$/, "Invalid numeric ID.");

export const journeyTriggerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("audience"),
    audienceId: z.string().trim().max(64).default(""),
    mode: z.enum(["ongoing", "once"]).default("ongoing"),
  }),
  z.object({
    type: z.literal("contact_mirror_rule"),
    rules: queryGroupSchema.default(EMPTY_QUERY_GROUP),
    enrollExisting: z.boolean().default(false),
  }),
  z.object({
    type: z.literal("funraisin_registration"),
    eventIds: z.array(numericIdSchema).max(50).default([]),
    paidOnly: z.boolean().default(true),
    enrollExisting: z.boolean().default(false),
  }),
  z.object({
    type: z.literal("funraisin_donation"),
    eventIds: z.array(numericIdSchema).max(50).default([]),
    minAmount: z.number().min(0).max(10_000_000).nullable().optional(),
    maxAmount: z.number().min(0).max(10_000_000).nullable().optional(),
    enrollExisting: z.boolean().default(false),
  }),
  z.object({
    type: z.literal("campaign_engagement"),
    campaignId: z.string().trim().max(64).default(""),
    event: z.enum(["opened", "clicked"]).default("clicked"),
    linkUrl: z.string().trim().max(500).nullable().optional(),
    includeAppleMpp: z.boolean().default(false),
    enrollExisting: z.boolean().default(false),
  }),
  z.object({
    type: z.literal("manual"),
  }),
]);
export type JourneyTrigger = z.infer<typeof journeyTriggerSchema>;

export const journeyConditionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("prior_email_engagement"),
    stepId: z.string().trim().max(64).default(""),
    event: z.enum(["opened", "clicked"]).default("opened"),
    includeAppleMpp: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal("contact_mirror_rule"),
    rules: queryGroupSchema.default(EMPTY_QUERY_GROUP),
  }),
  z.object({
    kind: z.literal("audience_member"),
    audienceId: z.string().trim().max(64).default(""),
    inAudience: z.boolean().default(true),
  }),
  z.object({
    kind: z.literal("preference_category"),
    categoryId: z.string().trim().max(64).default(""),
    optedIn: z.boolean().default(true),
  }),
]);
export type JourneyCondition = z.infer<typeof journeyConditionSchema>;

export const journeyStepSchema = z.discriminatedUnion("type", [
  z.object({
    id: stepIdSchema,
    type: z.literal("send_email"),
    label: z.string().trim().min(1).max(120),
    nextStepId: stepIdSchema.nullable().default(null),
  }),
  z.object({
    id: stepIdSchema,
    type: z.literal("wait_duration"),
    label: z.string().trim().min(1).max(120),
    amount: z.number().int().min(1).max(365),
    unit: z.enum(["minutes", "hours", "days", "weeks"]),
    respectSendWindow: z.boolean().default(true),
    nextStepId: stepIdSchema.nullable().default(null),
  }),
  z.object({
    id: stepIdSchema,
    type: z.literal("wait_until_date"),
    label: z.string().trim().min(1).max(120),
    mode: z.enum(["fixed", "event_relative"]).default("fixed"),
    fixedDate: z.string().trim().max(32).optional().default(""),
    relativeDays: z.number().int().min(-365).max(365).optional().default(-7),
    localTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM 24-hour time.")
      .default("09:00"),
    timeZone: z.string().trim().max(64).optional(),
    nextStepId: stepIdSchema.nullable().default(null),
  }),
  z.object({
    id: stepIdSchema,
    type: z.literal("condition_split"),
    label: z.string().trim().min(1).max(120),
    condition: journeyConditionSchema,
    yesStepId: stepIdSchema.nullable().default(null),
    noStepId: stepIdSchema.nullable().default(null),
  }),
  z.object({
    id: stepIdSchema,
    type: z.literal("exit"),
    label: z.string().trim().min(1).max(120),
    reason: z.string().trim().max(120).optional().default("Reached exit step"),
  }),
]);
export type JourneyStep = z.infer<typeof journeyStepSchema>;

export const journeyExitRulesSchema = z.object({
  exitOnUnsubscribe: z.boolean().default(true),
  exitAudienceIds: z
    .array(z.string().trim().min(1).max(64))
    .max(20)
    .default([]),
  exitOnFunraisinDonation: z
    .object({
      enabled: z.boolean().default(false),
      eventIds: z.array(numericIdSchema).max(50).default([]),
      minAmount: z.number().min(0).max(10_000_000).nullable().optional(),
    })
    .default({ enabled: false, eventIds: [] }),
  contactRules: queryGroupSchema.default(EMPTY_QUERY_GROUP),
});
export type JourneyExitRules = z.infer<typeof journeyExitRulesSchema>;

export const journeyGoalSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("audience_member"),
      audienceId: z.string().trim().min(1).max(64),
    }),
    z.object({
      type: z.literal("funraisin_donation"),
      eventIds: z.array(numericIdSchema).max(50).default([]),
      minAmount: z.number().min(0).max(10_000_000).nullable().optional(),
    }),
    z.object({
      type: z.literal("email_click"),
      stepId: stepIdSchema.nullable().optional(),
    }),
  ])
  .nullable();
export type JourneyGoal = z.infer<typeof journeyGoalSchema>;

export const journeySendWindowSchema = z
  .object({
    enabled: z.boolean().default(false),
    timeZone: z
      .string()
      .refine((v) => (timeZones as readonly string[]).includes(v), {
        message: "Choose a supported workspace time zone.",
      })
      .default(defaultTimeZone),
    daysOfWeek: z
      .array(z.number().int().min(0).max(6))
      .min(1, "Select at least one day of the week.")
      .max(7)
      .default([1, 2, 3, 4, 5]),
    startHour: z.number().int().min(0).max(23).default(8),
    endHour: z.number().int().min(1).max(24).default(19),
  })
  .refine((w) => !w.enabled || w.endHour > w.startHour, {
    message: "Send window end hour must be after start hour.",
  })
  .nullable();
export type JourneySendWindow = z.infer<typeof journeySendWindowSchema>;

export const journeyVersionPatchSchema = z.object({
  trigger: journeyTriggerSchema.optional(),
  entryStepId: stepIdSchema.nullable().optional(),
  steps: z.array(journeyStepSchema).max(50).optional(),
  exitRules: journeyExitRulesSchema.optional(),
  goal: journeyGoalSchema.optional(),
  sendWindow: journeySendWindowSchema.optional(),
});

export type JourneyValidationIssue = {
  level: "error" | "warning";
  stepId?: string;
  message: string;
};

export function stepOutgoingIds(step: JourneyStep): string[] {
  if (step.type === "condition_split") {
    return [step.yesStepId, step.noStepId].filter((id): id is string =>
      Boolean(id),
    );
  }
  if (step.type === "exit") return [];
  return step.nextStepId ? [step.nextStepId] : [];
}

export function validateJourneyGraph(
  entryStepId: string | null,
  steps: readonly JourneyStep[],
  options: { requirePublishable?: boolean; trigger?: JourneyTrigger } = {},
): JourneyValidationIssue[] {
  const issues: JourneyValidationIssue[] = [];
  const byId = new Map<string, JourneyStep>();

  for (const step of steps) {
    if (byId.has(step.id)) {
      issues.push({
        level: "error",
        stepId: step.id,
        message: `Duplicate step ID "${step.id}".`,
      });
    } else {
      byId.set(step.id, step);
    }
  }

  if (steps.length > 50) {
    issues.push({
      level: "error",
      message: "A journey can contain at most 50 steps.",
    });
  }

  if (entryStepId && !byId.has(entryStepId)) {
    issues.push({
      level: "error",
      message: `Entry step "${entryStepId}" does not exist.`,
    });
  }

  if (options.requirePublishable && !entryStepId) {
    issues.push({
      level: "error",
      message: "Add at least one step before publishing this journey.",
    });
  }

  // Validate outgoing links and step-specific invariants.
  for (const step of steps) {
    for (const target of stepOutgoingIds(step)) {
      if (!byId.has(target)) {
        issues.push({
          level: "error",
          stepId: step.id,
          message: `Step "${step.label}" points to missing step "${target}".`,
        });
      }
    }

    if (step.type === "wait_until_date") {
      if (step.mode === "fixed" && options.requirePublishable) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(step.fixedDate || "")) {
          issues.push({
            level: "error",
            stepId: step.id,
            message: `Step "${step.label}" requires a valid target date (YYYY-MM-DD).`,
          });
        }
      }
      if (
        step.mode === "event_relative" &&
        options.requirePublishable &&
        options.trigger &&
        options.trigger.type !== "funraisin_registration" &&
        options.trigger.type !== "funraisin_donation"
      ) {
        issues.push({
          level: "warning",
          stepId: step.id,
          message: `Step "${step.label}" waits relative to a Funraisin event date, which is only populated by Funraisin triggers.`,
        });
      }
    }

    if (step.type === "condition_split") {
      if (step.condition.kind === "prior_email_engagement") {
        const ref = step.condition.stepId
          ? byId.get(step.condition.stepId)
          : undefined;
        if (options.requirePublishable && (!ref || ref.type !== "send_email")) {
          issues.push({
            level: "error",
            stepId: step.id,
            message: `Branch "${step.label}" must reference a valid Send Email step.`,
          });
        }
      } else if (
        step.condition.kind === "audience_member" &&
        options.requirePublishable &&
        !step.condition.audienceId
      ) {
        issues.push({
          level: "error",
          stepId: step.id,
          message: `Branch "${step.label}" must select an Audience.`,
        });
      } else if (
        step.condition.kind === "preference_category" &&
        options.requirePublishable &&
        !step.condition.categoryId
      ) {
        issues.push({
          level: "error",
          stepId: step.id,
          message: `Branch "${step.label}" must select a Preference Category.`,
        });
      } else if (
        step.condition.kind === "contact_mirror_rule" &&
        options.requirePublishable &&
        !step.condition.rules.items.length
      ) {
        issues.push({
          level: "error",
          stepId: step.id,
          message: `Branch "${step.label}" needs at least one Contact field rule.`,
        });
      }
    }
  }

  // Cycle detection & reachability from entryStepId.
  const visiting = new Set<string>();
  const visited = new Set<string>();
  let hasCycle = false;

  function dfs(id: string) {
    if (visiting.has(id)) {
      hasCycle = true;
      return;
    }
    if (visited.has(id)) return;
    const node = byId.get(id);
    if (!node) return;
    visiting.add(id);
    for (const next of stepOutgoingIds(node)) {
      dfs(next);
    }
    visiting.delete(id);
    visited.add(id);
  }

  if (entryStepId && byId.has(entryStepId)) {
    dfs(entryStepId);
  }
  if (hasCycle) {
    issues.push({
      level: "error",
      message: "Journey steps cannot loop back on themselves.",
    });
  }

  // Validate trigger configuration when publishing.
  if (options.requirePublishable && options.trigger) {
    const t = options.trigger;
    if (t.type === "audience" && !t.audienceId) {
      issues.push({
        level: "error",
        message: "Select an Audience for the entry trigger before publishing.",
      });
    } else if (t.type === "contact_mirror_rule" && !t.rules.items.length) {
      issues.push({
        level: "error",
        message:
          "Add at least one Salesforce Contact field filter to the entry trigger before publishing.",
      });
    } else if (t.type === "campaign_engagement" && !t.campaignId) {
      issues.push({
        level: "error",
        message: "Select a sent Campaign for the engagement trigger.",
      });
    } else if (
      t.type === "funraisin_donation" &&
      t.minAmount != null &&
      t.maxAmount != null &&
      t.maxAmount < t.minAmount
    ) {
      issues.push({
        level: "error",
        message: "Maximum donation amount must be at least the minimum amount.",
      });
    }

    const reachableEmails = [...visited].filter(
      (id) => byId.get(id)?.type === "send_email",
    );
    if (!reachableEmails.length) {
      issues.push({
        level: "error",
        message:
          "Add at least one reachable Send Email step before publishing.",
      });
    }
  }

  for (const step of steps) {
    if (entryStepId && byId.has(entryStepId) && !visited.has(step.id)) {
      issues.push({
        level: "warning",
        stepId: step.id,
        message: `Step "${step.label}" is not reachable from the entry trigger.`,
      });
    }
  }

  return issues;
}

export type JourneyBlueprintId =
  "blank" | "welcome" | "event_coaching" | "donor_thank_you";

export type JourneyBlueprint = {
  id: JourneyBlueprintId;
  name: string;
  description: string;
  trigger: JourneyTrigger;
  entryStepId: string;
  steps: JourneyStep[];
  emails: {
    stepId: string;
    name: string;
    subject: string;
  }[];
  exitRules: JourneyExitRules;
  sendWindow: JourneySendWindow;
};

export const JOURNEY_BLUEPRINTS: readonly JourneyBlueprint[] = [
  {
    id: "blank",
    name: "Blank journey",
    description: "Start clean with a trigger and a single email step.",
    trigger: { type: "audience", audienceId: "", mode: "ongoing" },
    entryStepId: "email_1",
    steps: [
      {
        id: "email_1",
        type: "send_email",
        label: "Email 1",
        nextStepId: null,
      },
    ],
    emails: [{ stepId: "email_1", name: "Email 1", subject: "" }],
    exitRules: {
      exitOnUnsubscribe: true,
      exitAudienceIds: [],
      exitOnFunraisinDonation: { enabled: false, eventIds: [] },
      contactRules: EMPTY_QUERY_GROUP,
    },
    sendWindow: {
      enabled: false,
      timeZone: defaultTimeZone,
      daysOfWeek: [1, 2, 3, 4, 5],
      startHour: 8,
      endHour: 19,
    },
  },
  {
    id: "welcome",
    name: "Supporter welcome series",
    description:
      "Send a welcome email, wait 3 days, then branch based on whether they opened it.",
    trigger: {
      type: "contact_mirror_rule",
      rules: EMPTY_QUERY_GROUP,
      enrollExisting: false,
    },
    entryStepId: "email_welcome",
    steps: [
      {
        id: "email_welcome",
        type: "send_email",
        label: "Welcome email",
        nextStepId: "wait_1",
      },
      {
        id: "wait_1",
        type: "wait_duration",
        label: "Wait 3 days",
        amount: 3,
        unit: "days",
        respectSendWindow: true,
        nextStepId: "split_opened",
      },
      {
        id: "split_opened",
        type: "condition_split",
        label: "Opened welcome email?",
        condition: {
          kind: "prior_email_engagement",
          stepId: "email_welcome",
          event: "opened",
          includeAppleMpp: false,
        },
        yesStepId: "email_impact",
        noStepId: "email_reminder",
      },
      {
        id: "email_impact",
        type: "send_email",
        label: "Share our impact",
        nextStepId: null,
      },
      {
        id: "email_reminder",
        type: "send_email",
        label: "Friendly follow-up",
        nextStepId: null,
      },
    ],
    emails: [
      {
        stepId: "email_welcome",
        name: "Welcome email",
        subject: "Welcome to Mito Foundation, {{contact.FirstName|there}}",
      },
      {
        stepId: "email_impact",
        name: "Share our impact",
        subject: "How your support changes lives",
      },
      {
        stepId: "email_reminder",
        name: "Friendly follow-up",
        subject: "We're glad you're here, {{contact.FirstName|there}}",
      },
    ],
    exitRules: {
      exitOnUnsubscribe: true,
      exitAudienceIds: [],
      exitOnFunraisinDonation: { enabled: false, eventIds: [] },
      contactRules: EMPTY_QUERY_GROUP,
    },
    sendWindow: {
      enabled: true,
      timeZone: defaultTimeZone,
      daysOfWeek: [1, 2, 3, 4, 5],
      startHour: 8,
      endHour: 19,
    },
  },
  {
    id: "event_coaching",
    name: "Funraisin event coaching",
    description:
      "Trigger on new Funraisin registrations to welcome entrants and coach fundraising.",
    trigger: {
      type: "funraisin_registration",
      eventIds: [],
      paidOnly: true,
      enrollExisting: false,
    },
    entryStepId: "email_reg_welcome",
    steps: [
      {
        id: "email_reg_welcome",
        type: "send_email",
        label: "Registration welcome",
        nextStepId: "wait_tips",
      },
      {
        id: "wait_tips",
        type: "wait_duration",
        label: "Wait 5 days",
        amount: 5,
        unit: "days",
        respectSendWindow: true,
        nextStepId: "email_tips",
      },
      {
        id: "email_tips",
        type: "send_email",
        label: "Fundraising tips",
        nextStepId: null,
      },
    ],
    emails: [
      {
        stepId: "email_reg_welcome",
        name: "Registration welcome",
        subject: "You're registered, {{contact.FirstName|there}}!",
      },
      {
        stepId: "email_tips",
        name: "Fundraising tips",
        subject: "3 easy ways to kick off your fundraising",
      },
    ],
    exitRules: {
      exitOnUnsubscribe: true,
      exitAudienceIds: [],
      exitOnFunraisinDonation: { enabled: false, eventIds: [] },
      contactRules: EMPTY_QUERY_GROUP,
    },
    sendWindow: {
      enabled: true,
      timeZone: defaultTimeZone,
      daysOfWeek: [1, 2, 3, 4, 5],
      startHour: 8,
      endHour: 19,
    },
  },
  {
    id: "donor_thank_you",
    name: "Donor thank you & impact",
    description:
      "Send an immediate thank you when a Funraisin donation arrives, then follow up 7 days later.",
    trigger: {
      type: "funraisin_donation",
      eventIds: [],
      minAmount: null,
      maxAmount: null,
      enrollExisting: false,
    },
    entryStepId: "email_thanks",
    steps: [
      {
        id: "email_thanks",
        type: "send_email",
        label: "Thank you email",
        nextStepId: "wait_7d",
      },
      {
        id: "wait_7d",
        type: "wait_duration",
        label: "Wait 7 days",
        amount: 7,
        unit: "days",
        respectSendWindow: true,
        nextStepId: "email_story",
      },
      {
        id: "email_story",
        type: "send_email",
        label: "Impact update",
        nextStepId: null,
      },
    ],
    emails: [
      {
        stepId: "email_thanks",
        name: "Thank you email",
        subject:
          "Thank you for your generous gift, {{contact.FirstName|there}}",
      },
      {
        stepId: "email_story",
        name: "Impact update",
        subject: "See the difference your donation makes",
      },
    ],
    exitRules: {
      exitOnUnsubscribe: true,
      exitAudienceIds: [],
      exitOnFunraisinDonation: { enabled: false, eventIds: [] },
      contactRules: EMPTY_QUERY_GROUP,
    },
    sendWindow: {
      enabled: true,
      timeZone: defaultTimeZone,
      daysOfWeek: [1, 2, 3, 4, 5],
      startHour: 8,
      endHour: 19,
    },
  },
];

export function getJourneyBlueprint(id?: string): JourneyBlueprint {
  return JOURNEY_BLUEPRINTS.find((b) => b.id === id) ?? JOURNEY_BLUEPRINTS[0]!;
}
