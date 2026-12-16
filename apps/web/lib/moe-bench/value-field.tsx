"use client";

/**
 * One content key's value field, fitted to its type (moved out of the old Bench's content-editor.tsx, so both Bench
 * pages edit a value the same way; each page passes its own look):
 *
 * - text (prompts, skills, copy): a textarea;
 * - list or table: one field per entry, the entries fixed (their shape is scaffold);
 * - model: a model key, offered the models the contract passes for that key here (the row's `models`, from GET /keys);
 * - number with named values (Off / On, Low / Medium / High): a pick, storing the number;
 * - number (settings): a stepper inside the key's range and step;
 * - json: the value as JSON text.
 */

import type { Ref } from "react";
import type { ContentKeyRow } from "@simplesurface/shared";

import { keyLabel } from "./content-api";

export const FIELD_COPY = {
  seconds: (ms: number) => `= ${ms / 1000} s`,
  range: (min?: number, max?: number, step?: number) =>
    `Allowed: ${min ?? "any"}–${max ?? "any"}${step && step !== 1 ? `, step ${step}` : ""}`,
  modelHint: "A model key. An automatic test checks that this server can reach it.",
} as const;

/** The classes a page draws the field with. */
export type FieldLook = {
  /** Text areas, inputs and selects. */
  field: string;
  /** The stepper's − and + buttons. */
  button: string;
  /** Small mono labels (entry numbers, table entry names). */
  mono: string;
  /** The muted line under a field. */
  hint: string;
};

export const asText = (v: unknown): string =>
  typeof v === "string" ? v : v === null || v === undefined ? "" : JSON.stringify(v, null, 2);

/**
 * The models a pick of this key can name: the server's list for the key (ContentKeyRow.models: the registry's models
 * whose checks pass in this environment, image models for the image key, models that read images for the design
 * check). Every Bench editor reads it from the row, so all offer the same list, and the contract refuses none of it.
 */
export const modelOptions = (row: ContentKeyRow): readonly string[] => row.models ?? [];

export function ValueField({
  row,
  value,
  onValue,
  jsonText,
  onJsonText,
  look,
  areaRef,
}: {
  row: ContentKeyRow;
  value: unknown;
  onValue: (v: unknown) => void;
  /** A json key edits its text; it is parsed on save. */
  jsonText: string;
  onJsonText: (t: string) => void;
  look: FieldLook;
  /** The text field, for a skill section to scroll to. */
  areaRef?: Ref<HTMLTextAreaElement>;
}) {
  if (row.value === "text") {
    return (
      <textarea
        ref={areaRef}
        aria-label={keyLabel(row.key)}
        data-testid="content-text"
        value={typeof value === "string" ? value : asText(value)}
        onChange={(e) => onValue(e.target.value)}
        rows={Math.min(18, Math.max(4, asText(value).split("\n").length + 1))}
        spellCheck={false}
        className={`${look.field} resize-y`}
      />
    );
  }
  if (row.value === "list") {
    const list = Array.isArray(value) ? (value as string[]) : [];
    return (
      <ol className="m-0 flex list-none flex-col gap-1 p-0">
        {list.map((v, i) => (
          <li key={i} className="flex items-start gap-1.5">
            <span className={`${look.mono} w-5 flex-none pt-1.5 text-right`}>{i + 1}</span>
            <textarea
              aria-label={`Entry ${i + 1}`}
              value={v}
              rows={Math.min(6, Math.max(1, Math.ceil(v.length / 48)))}
              onChange={(e) => onValue(list.map((x, j) => (j === i ? e.target.value : x)))}
              className={`${look.field} resize-y`}
            />
          </li>
        ))}
      </ol>
    );
  }
  if (row.value === "table") {
    const table = (value && typeof value === "object" ? value : {}) as Record<string, string>;
    return (
      <div className="flex flex-col gap-1.5">
        {Object.keys(table).map((k) => (
          <label key={k} className="flex flex-col gap-0.5">
            <span className={`${look.mono} `}>{k}</span>
            <textarea
              aria-label={k}
              value={table[k] ?? ""}
              rows={Math.min(6, Math.max(1, Math.ceil((table[k] ?? "").length / 48)))}
              onChange={(e) => onValue({ ...table, [k]: e.target.value })}
              className={`${look.field} resize-y`}
            />
          </label>
        ))}
      </div>
    );
  }
  if (row.value === "model") {
    const listId = `models-${row.key.replace(/[^a-z0-9]/gi, "-")}`;
    return (
      <div className="flex flex-col gap-1">
        <input
          aria-label={keyLabel(row.key)}
          data-testid="content-model"
          list={listId}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onValue(e.target.value)}
          className={look.field}
        />
        <datalist id={listId}>
          {modelOptions(row).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <span className={look.hint}>{FIELD_COPY.modelHint}</span>
      </div>
    );
  }
  if (row.value === "number" && row.choices?.length) {
    // A setting whose values have names (Off / On, Low / Medium / High): a pick, storing the number.
    const n = typeof value === "number" ? value : Number(value) || 0;
    const min = row.min ?? 0;
    return (
      <div className="flex flex-col gap-1">
        <select
          aria-label={keyLabel(row.key)}
          data-testid="content-choice"
          value={n}
          onChange={(e) => onValue(Number(e.target.value))}
          className={`${look.field} w-60`}
        >
          {row.choices.map((name, i) => (
            <option key={name} value={min + i}>
              {name}
            </option>
          ))}
        </select>
        <span className={look.hint}>{`Stored as ${n}`}</span>
      </div>
    );
  }
  if (row.value === "number") {
    const n = typeof value === "number" ? value : Number(value) || 0;
    const step = row.step ?? 1;
    const clamp = (x: number) =>
      Math.min(
        row.max ?? Number.POSITIVE_INFINITY,
        Math.max(row.min ?? Number.NEGATIVE_INFINITY, x)
      );
    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Less"
            disabled={row.min !== undefined && n <= row.min}
            onClick={() => onValue(clamp(n - step))}
            className={look.button}
          >
            −
          </button>
          <input
            type="number"
            aria-label={keyLabel(row.key)}
            data-testid="content-number"
            value={n}
            min={row.min}
            max={row.max}
            step={step}
            onChange={(e) => onValue(Math.round(Number(e.target.value)))}
            onBlur={() => onValue(clamp(n))}
            className={`${look.field} w-32`}
          />
          <button
            type="button"
            aria-label="More"
            disabled={row.max !== undefined && n >= row.max}
            onClick={() => onValue(clamp(n + step))}
            className={look.button}
          >
            +
          </button>
        </div>
        <span className={look.hint}>
          {row.key.endsWith("_ms") ? `${FIELD_COPY.seconds(n)} · ` : ""}
          {row.unit === "cents" ? `= $${(n / 100).toFixed(2)} · ` : ""}
          {row.unit === "percent" ? `= ${n}% · ` : ""}
          {FIELD_COPY.range(row.min, row.max, row.step)}
        </span>
      </div>
    );
  }
  return (
    <textarea
      aria-label={keyLabel(row.key)}
      value={jsonText}
      onChange={(e) => onJsonText(e.target.value)}
      rows={8}
      spellCheck={false}
      className={`${look.field} resize-y`}
    />
  );
}
