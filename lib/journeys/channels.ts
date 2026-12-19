import { Prisma, type JourneyEmail, type Person } from "@prisma/client";
import type { TemplateContent } from "@templatical/types";
import { db } from "../db";
import { renderCampaignHtml } from "../campaign-email";
import { normalizeFooterContent } from "../email-footers";
import {
  buildMailgunRecipientVariables,
  prepareMailgunHtml,
} from "../campaign-sends";
import { recipientTrackingKey } from "../campaign-tracking";
import {
  mailgunStatus,
  resolveMailgunSendingDomain,
  sendMailgunMessage,
  type MailgunDomain,
} from "../mailgun";
import { AppError } from "../errors";
import { instrumentJourneyHtml, persistJourneyLinks } from "./tracking";
import type { JourneyChannel } from "./schema";

export type ConsentCheckResult =
  { allowed: true } | { allowed: false; reason: string; exitJourney: boolean };

/**
 * Re-evaluates consent just before sending a journey email.
 * Mirrors campaign-sends.ts rules: global suppressions, PersonEmail aliases,
 * MarketingResubscription overrides, UnsubscribeEvent, Person.optedOut/unavailable,
 * and CategoryPreference opt-outs/exclusions.
 */
export async function checkEmailConsent(input: {
  personId: string;
  email: string;
  serviceNotice: boolean;
  preferenceCategoryId: string | null;
  preferenceExclusionIds: string[];
}): Promise<ConsentCheckResult> {
  const email = input.email.trim().toLowerCase();
  if (!email) {
    return {
      allowed: false,
      reason: "Contact has no email address",
      exitJourney: true,
    };
  }

  const [row] = await db.$queryRaw<
    {
      unavailable: boolean;
      optedOut: boolean;
      deliveryBlocked: boolean;
      suppressed: boolean;
      categoryOptedOut: boolean;
      preferenceExcluded: boolean;
    }[]
  >(Prisma.sql`
    WITH target AS (
      SELECT p.id, p."orgId", p."optedOut", p.unavailable
      FROM "forcemultiplier"."Person" original
      JOIN "forcemultiplier"."Person" p ON p.id = COALESCE(original."mergedIntoId", original.id)
      WHERE original.id = ${input.personId}
      LIMIT 1
    )
    SELECT
      COALESCE(t.unavailable, FALSE) OR EXISTS (
        SELECT 1 FROM "forcemultiplier"."Person" shared
        WHERE shared."orgId" = t."orgId" AND shared.email = ${email}
          AND shared.unavailable AND shared."mergedIntoId" IS NULL
      ) AS unavailable,
      COALESCE(t."optedOut", FALSE) OR EXISTS (
        SELECT 1 FROM "forcemultiplier"."Person" shared
        WHERE shared."orgId" = t."orgId" AND shared.email = ${email}
          AND shared."optedOut" AND shared."mergedIntoId" IS NULL
      ) AS "optedOut",
      EXISTS (
        SELECT 1 FROM "forcemultiplier"."Suppression" s
        WHERE s.email = ${email}
          AND s.kind NOT IN ('global_unsubscribe', 'marketing_unsubscribe')
      ) AS "deliveryBlocked",
      (
        EXISTS (
          SELECT 1 FROM "forcemultiplier"."Suppression" s
          WHERE s.email = ${email}
            AND s.kind IN ('global_unsubscribe', 'marketing_unsubscribe')
        )
        OR EXISTS (
          SELECT 1 FROM "forcemultiplier"."PersonEmail" pe
          JOIN "forcemultiplier"."Suppression" s ON s.email = pe.email
          WHERE pe."personId" = t.id
            AND s.kind IN ('global_unsubscribe', 'marketing_unsubscribe')
            AND NOT EXISTS (
              SELECT 1 FROM "forcemultiplier"."MarketingResubscription" consent
              WHERE consent.email = ${email} AND consent.status = 'completed'
                AND consent."consentAt" > COALESCE(s."occurredAt", s."createdAt")
                AND consent."createdAt" > s."createdAt"
            )
        )
        OR EXISTS (
          SELECT 1 FROM "forcemultiplier"."UnsubscribeEvent" u
          WHERE LOWER(u.email) = ${email}
            AND NOT EXISTS (
              SELECT 1 FROM "forcemultiplier"."MarketingResubscription" consent
              WHERE consent.email = ${email} AND consent.status = 'completed'
                AND consent."consentAt" > u."optOutAt"
                AND consent."createdAt" > u."discoveredAt"
            )
        )
      ) AS suppressed,
      ${
        input.preferenceCategoryId
          ? Prisma.sql`EXISTS (
              SELECT 1 FROM "forcemultiplier"."CategoryPreference" cp
              WHERE cp.email = ${email}
                AND cp."categoryId" = ${input.preferenceCategoryId}
                AND NOT cp."optedIn"
            )`
          : Prisma.sql`FALSE`
      } AS "categoryOptedOut",
      ${
        input.preferenceExclusionIds.length
          ? Prisma.sql`EXISTS (
              SELECT 1 FROM "forcemultiplier"."CategoryPreference" cp
              WHERE cp.email = ${email}
                AND cp."categoryId" IN (${Prisma.join(input.preferenceExclusionIds)})
                AND cp."optedIn"
            )`
          : Prisma.sql`FALSE`
      } AS "preferenceExcluded"
    FROM (SELECT 1) dummy
    LEFT JOIN target t ON TRUE
  `);

  if (!row) return { allowed: true };
  if (row.deliveryBlocked) {
    return {
      allowed: false,
      reason: "Delivery blocked (bounce or spam complaint)",
      exitJourney: true,
    };
  }
  if (row.unavailable) {
    return {
      allowed: false,
      reason: "Contact is excluded in Salesforce Contact mirror",
      exitJourney: true,
    };
  }
  if (!input.serviceNotice) {
    if (row.optedOut || row.suppressed) {
      return {
        allowed: false,
        reason: "Globally unsubscribed or opted out",
        exitJourney: true,
      };
    }
    if (row.categoryOptedOut) {
      return {
        allowed: false,
        reason: "Opted out of email preference category",
        exitJourney: false,
      };
    }
    if (row.preferenceExcluded) {
      return {
        allowed: false,
        reason: "Excluded by preference category rule",
        exitJourney: false,
      };
    }
  }
  return { allowed: true };
}

function interpolateMailgunVars(
  template: string,
  variables: Record<string, string>,
): string {
  return template.replace(/%recipient\.([A-Za-z0-9_]+)%/g, (full, key) =>
    key in variables ? variables[key]! : full,
  );
}

function interpolateSubjectMergeTags(
  subject: string,
  person: { firstName: string | null; lastName: string | null; email: string },
  data: Record<string, unknown>,
): string {
  return subject.replace(
    /\{\{\s*contact\.([A-Za-z0-9_.]+)(?:\s*\|([^}]*))?\s*\}\}/g,
    (_full, field: string, rawFallback?: string) => {
      const fallback = (
        rawFallback ?? (field === "FirstName" ? "there" : "")
      ).trim();
      let value = "";
      if (field === "FirstName") value = person.firstName ?? "";
      else if (field === "LastName") value = person.lastName ?? "";
      else if (field === "Email") value = person.email;
      else if (data[field] !== undefined && data[field] !== null)
        value = String(data[field]);
      return value.trim() || fallback;
    },
  );
}

export type JourneyEmailDispatchInput = {
  journeyId: string;
  versionId: string;
  enrollmentId: string;
  stepId: string;
  person: Pick<Person, "id" | "firstName" | "lastName" | "email">;
  toEmail: string;
  context: Record<string, unknown>;
  emailConfig: JourneyEmail & {
    footer: { content: Prisma.JsonValue } | null;
  };
  domains?: readonly MailgunDomain[];
};

export async function dispatchJourneyEmail(input: JourneyEmailDispatchInput) {
  const {
    journeyId,
    versionId,
    enrollmentId,
    stepId,
    person,
    toEmail,
    context,
    emailConfig,
  } = input;

  // Idempotency guard: never send the same enrollment+step twice.
  const existing = await db.journeyDelivery.findUnique({
    where: { enrollmentId_stepId: { enrollmentId, stepId } },
  });
  if (existing && existing.status !== "queued") {
    return existing;
  }

  const domains = input.domains ?? (await mailgunStatus()).domains;
  const sendingDomain = resolveMailgunSendingDomain(
    emailConfig.fromEmail,
    emailConfig.serviceNotice ? "service" : "marketing",
    domains,
  );
  if (!sendingDomain) {
    throw new AppError(
      "The From email must align with a verified Mailgun sending domain.",
      409,
    );
  }

  const trackingKey = recipientTrackingKey(`${enrollmentId}:${toEmail}`);
  const renderedSubject = interpolateSubjectMergeTags(
    emailConfig.subject,
    {
      firstName: person.firstName,
      lastName: person.lastName,
      email: toEmail,
    },
    context,
  );

  const delivery =
    existing ??
    (await db.journeyDelivery.create({
      data: {
        channel: "email",
        journeyId,
        versionId,
        enrollmentId,
        stepId,
        personId: person.id,
        toAddress: toEmail,
        subject: renderedSubject,
        status: "queued",
        provider: "mailgun",
        trackingKey,
      },
    }));

  try {
    const renderedHtml = await renderCampaignHtml(
      emailConfig.content as unknown as TemplateContent,
      emailConfig.footer?.content
        ? normalizeFooterContent(emailConfig.footer.content)
        : null,
    );
    const prepared = prepareMailgunHtml(renderedHtml, {
      serviceNotice: emailConfig.serviceNotice,
    });
    const fullName =
      [person.firstName, person.lastName].filter(Boolean).join(" ") || null;
    const variables = buildMailgunRecipientVariables(
      {
        email: toEmail,
        name: fullName,
        trackingKey,
        data: context,
      },
      prepared.slots,
      `journey_${delivery.id}`,
      emailConfig.serviceNotice,
    );
    const instrumented = instrumentJourneyHtml(
      prepared.html,
      versionId,
      stepId,
      delivery.id,
      trackingKey,
    );
    await persistJourneyLinks(versionId, stepId, instrumented.links);
    const finalHtml = interpolateMailgunVars(instrumented.html, variables);

    const headers: Record<string, string> | undefined =
      emailConfig.serviceNotice
        ? undefined
        : {
            "List-Unsubscribe": `<${variables.one_click_unsubscribe_url}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          };

    const result = await sendMailgunMessage({
      domain: sendingDomain,
      from: `${emailConfig.fromName} <${emailConfig.fromEmail}>`,
      to: toEmail,
      subject: renderedSubject,
      html: finalHtml,
      replyTo: emailConfig.replyToEmail,
      headers,
      variables: {
        journey_delivery_id: delivery.id,
        journey_id: journeyId,
        enrollment_id: enrollmentId,
        step_id: stepId,
      },
      tags: [
        "journey",
        emailConfig.serviceNotice ? "service-notice" : "marketing",
        `journey:${journeyId}`,
      ],
    });

    return await db.journeyDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "submitted",
        providerMessageId: result.id,
        sentAt: new Date(),
        error: null,
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message.slice(0, 400) : "Send failed.";
    await db.journeyDelivery.update({
      where: { id: delivery.id },
      data: { status: "failed", error: message },
    });
    throw error;
  }
}

/**
 * Channel dispatch seam reserved for Phase 3 (Twilio SMS).
 */
export function isChannelSupported(channel: JourneyChannel): boolean {
  return channel === "email";
}
