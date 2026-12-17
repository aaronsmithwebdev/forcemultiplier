"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { FilePenLine, Plus, Search, Sparkles, Trash2 } from "lucide-react";
import { api, Button, Empty, Heading, Loading, Notice } from "./common";
import { useDate } from "./time-zone";

type TemplateRow = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  _count: { revisions: number };
};

export function EmailTemplates() {
  const date = useDate();
  const [rows, setRows] = useState<TemplateRow[] | null>(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api("templates")
      .then(setRows)
      .catch((e) => setError(e.message));
  }, []);

  const filtered = rows?.filter((row) =>
    row.name.toLowerCase().includes(search.toLowerCase()),
  );

  async function create(startWithAi = false) {
    setBusy(startWithAi ? "create-ai" : "create");
    setError("");
    try {
      const template = await api("templates", "POST", {
        name: "Untitled email",
      });
      window.location.assign(
        `/templates/${template.id}${startWithAi ? "?ai=1" : ""}`,
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy("");
    }
  }

  async function remove(row: TemplateRow) {
    if (!window.confirm(`Delete “${row.name}” and its version history?`))
      return;
    setBusy(row.id);
    setError("");
    try {
      await api(`templates/${row.id}`, "DELETE");
      setRows((current) => current?.filter((item) => item.id !== row.id) || []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <>
      <Heading
        title="Email templates"
        action={
          <div className="button-row">
            <Button
              variant="secondary"
              busy={busy === "create-ai"}
              disabled={Boolean(busy)}
              onClick={() => void create(true)}
            >
              <Sparkles size={16} /> New with AI
            </Button>
            <Button
              busy={busy === "create"}
              disabled={Boolean(busy)}
              onClick={() => void create(false)}
            >
              <Plus size={17} /> New template
            </Button>
          </div>
        }
      />
      <Notice message={error} />
      <section className="card">
        <div className="section-toolbar">
          <div className="search-box">
            <Search size={17} />
            <input
              aria-label="Search templates"
              placeholder="Search templates…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        </div>
        {!rows ? (
          <Loading />
        ) : !filtered?.length ? (
          <Empty title={search ? "No matching templates" : "No templates"}>
            {!search && (
              <Button busy={busy === "create"} onClick={() => void create()}>
                <Plus size={17} /> Create a template
              </Button>
            )}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Template</th>
                  <th>Last updated</th>
                  <th>Saved versions</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link
                        className="audience-name"
                        href={`/templates/${row.id}`}
                      >
                        <span className="row-icon">
                          <FilePenLine size={17} />
                        </span>
                        <div>
                          <strong>{row.name}</strong>
                          <small>Created {date(row.createdAt)}</small>
                        </div>
                      </Link>
                    </td>
                    <td>{date(row.updatedAt)}</td>
                    <td>{row._count.revisions.toLocaleString()}</td>
                    <td className="template-row-actions">
                      <Link
                        className="button secondary"
                        href={`/templates/${row.id}`}
                      >
                        Edit
                      </Link>
                      <button
                        className="button ghost icon-button"
                        aria-label={`Delete ${row.name}`}
                        disabled={busy === row.id}
                        onClick={() => void remove(row)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
