"use client";
import { useState } from "react";
import { api, Button, Copy, Notice } from "./common";
import { mirrorCsvBatches, type FieldBackfill } from "@/lib/mirror-field-input";

export function MirrorFieldImport({
  job,
  query,
  finish,
  busy,
  setBusy,
}: {
  job: FieldBackfill;
  query: string;
  finish: (message: string) => Promise<void>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [missing, setMissing] = useState(0);
  async function run(file?: File, acceptMissing?: number) {
    setBusy(true);
    setError("");
    setMissing(0);
    try {
      let matched = 0,
        scanned = 0;
      if (file) {
        if (file.size > 128 * 1024 * 1024)
          throw new Error(
            "Split files larger than 128 MB into separate CSVs with the same headers.",
          );
        setMessage("Checking CSV…");
        const text = await file.text();
        for (const batch of mirrorCsvBatches(text, job.types))
          scanned += batch.length;
        let sent = 0;
        for (const rows of mirrorCsvBatches(text, job.types)) {
          const result = await api("contact-mirror/field-import", "POST", {
            id: job.id,
            rows,
          });
          matched += result.matched;
          sent += rows.length;
          setMessage(
            `Imported ${sent.toLocaleString()} of ${scanned.toLocaleString()} rows…`,
          );
        }
      }
      const result = await api("contact-mirror/field-import", "POST", {
        id: job.id,
        acceptMissing,
      });
      if (!result.missing || result.missing === acceptMissing) {
        await finish(
          `${file ? `CSV imported. ${matched.toLocaleString()} matched, ${(scanned - matched).toLocaleString()} outside the mirror.` : `Field import finished with ${result.missing.toLocaleString()} missing values.`} Resume sync to keep the fields updated.`,
        );
        return;
      }
      setMissing(result.missing);
      setMessage(
        `${file ? `${matched.toLocaleString()} matched, ${(scanned - matched).toLocaleString()} outside the mirror. ` : ""}${result.missing.toLocaleString()} mirrored Contacts still need values.`,
      );
    } catch (e) {
      setError((e as Error).message + " You can retry the file.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <strong>Import {Object.keys(job.types).join(", ")}</strong>
      <p>
        To use a CSV, run this query in Workbench now and upload the export.
        Empty cells are saved as blank values.
      </p>
      <div>
        <code>{query}</code> <Copy value={query} />
      </div>
      <label>
        Workbench CSV{" "}
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void run(f);
          }}
        />
      </label>
      <span role="status">{message}</span>
      <Notice message={error} />
      {missing > 0 && (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void run(undefined, missing)}
        >
          Finish with {missing.toLocaleString()} Contacts missing values
        </Button>
      )}
    </div>
  );
}
