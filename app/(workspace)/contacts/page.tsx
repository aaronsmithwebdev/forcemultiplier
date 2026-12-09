import Link from "next/link";
import { Badge, Empty, Heading } from "@/components/common";
import { ContactsFilter } from "@/components/contacts-filter";
import { session } from "@/lib/auth";
import {
  contactsPageHref,
  displayContactValue,
  listMirrorContacts,
  MIRROR_CONTACTS_PAGE_SIZE,
  mirrorContactName,
  mirrorStatusSummary,
  parseContactsPage,
  parseMirrorContactStatus,
} from "@/lib/contacts";
import { formatDate } from "@/lib/time-zone";

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string | string[];
    status?: string | string[];
    page?: string | string[];
  }>;
}) {
  const [params, user] = await Promise.all([searchParams, session()]);
  const q = firstParam(params.q) ?? "";
  const status = parseMirrorContactStatus(firstParam(params.status));
  const page = parseContactsPage(firstParam(params.page));

  const data = await listMirrorContacts({ q, status, page });
  const isAdmin = user?.role === "admin";
  const filtered = Boolean(data.search || data.status !== "all");
  const offset = (data.page - 1) * MIRROR_CONTACTS_PAGE_SIZE;
  const shownEnd = Math.min(offset + data.contacts.length, data.filteredCount);

  return (
    <>
      <Heading
        title="Contacts"
        action={
          isAdmin ? (
            <Link className="button secondary" href="/connections">
              Mirror settings
            </Link>
          ) : undefined
        }
      />
      <p className="page-intro">
        Browse and search active Salesforce Contacts stored in the local mirror.
        Campaign sends still apply the workspace suppression ledger.
      </p>
      <section className="card">
        <div className="section-toolbar">
          <div>
            <h2>
              Salesforce Contact mirror
              {data.totalCount > 0 && ` (${data.totalCount.toLocaleString()})`}
            </h2>
            <p>
              {!data.salesforceConnected
                ? "Connect Salesforce before syncing mirrored Contacts."
                : data.orgMismatch
                  ? "The connected Salesforce org does not match the mirrored data. Review Connections before browsing."
                  : mirrorStatusSummary(data.sync, data.timeZone)}
              {isAdmin && (
                <>
                  {" "}
                  <Link href="/connections">Manage mirror</Link>
                </>
              )}
            </p>
          </div>
          {data.salesforceConnected && !data.orgMismatch && (
            <ContactsFilter
              initialSearch={data.search}
              initialStatus={data.status}
            />
          )}
        </div>

        {!data.salesforceConnected ? (
          <Empty
            title="Salesforce is not connected"
            description={
              isAdmin
                ? "Connect Salesforce and turn on the Contact mirror in Connections to view contacts here."
                : "Ask a workspace admin to connect Salesforce and enable the Contact mirror."
            }
          />
        ) : data.orgMismatch ? (
          <Empty
            title="Salesforce org changed"
            description={
              isAdmin
                ? "Review the Salesforce Contact mirror in Connections before browsing contacts."
                : "Ask a workspace admin to review the Salesforce connection."
            }
          />
        ) : data.totalCount === 0 ? (
          <Empty
            title="No mirrored contacts yet"
            description={
              data.sync?.enabled
                ? "The Contact mirror is syncing. Contacts will appear here as pages complete."
                : isAdmin
                  ? "Enable the Salesforce Contact mirror in Connections to copy Contacts into this workspace."
                  : "Ask a workspace admin to turn on the Salesforce Contact mirror."
            }
          />
        ) : data.contacts.length === 0 ? (
          <Empty
            title={
              filtered ? "No matching contacts" : "No contacts on this page"
            }
            description={
              filtered
                ? "Try a different name, email, Salesforce ID, or status filter."
                : "Return to an earlier page to view mirrored contacts."
            }
          >
            <Link
              className="button secondary"
              href={
                filtered
                  ? "/contacts"
                  : contactsPageHref({
                      q: data.search,
                      status: data.status,
                      page: 1,
                    })
              }
            >
              {filtered ? "Clear filters" : "Back to page 1"}
            </Link>
          </Empty>
        ) : (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Contact</th>
                    <th>Email</th>
                    <th>Salesforce consent</th>
                    {data.extraFields.map((field) => (
                      <th key={field}>{field}</th>
                    ))}
                    <th>Updated in Salesforce</th>
                  </tr>
                </thead>
                <tbody>
                  {data.contacts.map((contact) => {
                    const extra =
                      contact.extraFields &&
                      typeof contact.extraFields === "object" &&
                      !Array.isArray(contact.extraFields)
                        ? (contact.extraFields as Record<string, unknown>)
                        : {};
                    return (
                      <tr key={contact.salesforceId}>
                        <td>
                          <Link
                            className="contact-link"
                            href={`/contacts/${encodeURIComponent(contact.salesforceId)}`}
                          >
                            <strong>{mirrorContactName(contact)}</strong>
                            <small className="block muted">
                              {contact.salesforceId}
                            </small>
                          </Link>
                        </td>
                        <td>{contact.email || "No email"}</td>
                        <td>
                          <Badge tone={contact.optedOut ? "amber" : "green"}>
                            {contact.optedOut
                              ? "Opted out in SF"
                              : "Not opted out in SF"}
                          </Badge>
                        </td>
                        {data.extraFields.map((field) => (
                          <td key={field}>
                            {displayContactValue(extra[field])}
                          </td>
                        ))}
                        <td>
                          {formatDate(contact.systemModstamp, data.timeZone)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <nav className="pagination" aria-label="Contacts pages">
              <span>
                {`${(offset + 1).toLocaleString()}–${shownEnd.toLocaleString()} of ${data.filteredCount.toLocaleString()} ${filtered ? "matches" : "contacts"}`}
              </span>
              {data.page > 1 && (
                <Link
                  className="button ghost"
                  href={contactsPageHref({
                    q: data.search,
                    status: data.status,
                    page: data.page - 1,
                  })}
                >
                  Previous
                </Link>
              )}
              {offset + MIRROR_CONTACTS_PAGE_SIZE < data.filteredCount && (
                <Link
                  className="button ghost"
                  href={contactsPageHref({
                    q: data.search,
                    status: data.status,
                    page: data.page + 1,
                  })}
                >
                  Next
                </Link>
              )}
            </nav>
          </>
        )}
      </section>
    </>
  );
}
