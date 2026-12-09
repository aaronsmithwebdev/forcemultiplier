"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Search, X } from "lucide-react";
import type { MirrorContactStatus } from "@/lib/contacts";

function buildHref(q: string, status: MirrorContactStatus) {
  const params = new URLSearchParams();
  const search = q.trim().slice(0, 100);
  if (search) params.set("q", search);
  if (status !== "all") params.set("status", status);
  const query = params.toString();
  return query ? `/contacts?${query}` : "/contacts";
}

export function ContactsFilter({
  initialSearch,
  initialStatus,
}: {
  initialSearch: string;
  initialStatus: MirrorContactStatus;
}) {
  const router = useRouter();
  const [query, setQuery] = useState(initialSearch);
  const [status, setStatus] = useState<MirrorContactStatus>(initialStatus);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    setQuery(initialSearch);
  }, [initialSearch]);

  useEffect(() => {
    setStatus(initialStatus);
  }, [initialStatus]);

  useEffect(() => {
    const trimmed = query.trim().slice(0, 100);
    if (trimmed === initialSearch) return;
    const timer = window.setTimeout(() => {
      startTransition(() => {
        router.replace(buildHref(trimmed, status), { scroll: false });
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query, status, initialSearch, router]);

  function navigate(nextQuery: string, nextStatus: MirrorContactStatus) {
    startTransition(() => {
      router.replace(buildHref(nextQuery, nextStatus), { scroll: false });
    });
  }

  const hasFilters = Boolean(query.trim() || status !== "all");

  return (
    <form
      action="/contacts"
      method="get"
      className="toolbar-actions"
      aria-busy={pending}
      onSubmit={(event) => {
        event.preventDefault();
        navigate(query, status);
      }}
    >
      <div className="search-box">
        {pending ? (
          <Loader2 size={16} className="spin" aria-hidden="true" />
        ) : (
          <Search size={16} aria-hidden="true" />
        )}
        <input
          type="search"
          name="q"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search mirrored contacts"
          placeholder="Search name, email, or Salesforce ID…"
        />
      </div>
      <select
        name="status"
        className="contacts-filter-select"
        aria-label="Filter contacts by Salesforce status"
        value={status}
        onChange={(event) => {
          const next = event.target.value as MirrorContactStatus;
          setStatus(next);
          navigate(query, next);
        }}
      >
        <option value="all">All statuses</option>
        <option value="not_opted_out">Not opted out in SF</option>
        <option value="opted_out">Opted out in SF</option>
        <option value="no_email">No email address</option>
      </select>
      {hasFilters && (
        <button
          type="button"
          className="button ghost"
          onClick={() => {
            setQuery("");
            setStatus("all");
            navigate("", "all");
          }}
        >
          <X size={14} aria-hidden="true" />
          Clear
        </button>
      )}
    </form>
  );
}
